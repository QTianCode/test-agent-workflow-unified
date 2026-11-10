#!/usr/bin/env python3
"""1-prd-analysis/prd_fetch.py — 语雀 PRD 获取编排：镜像 → 归一化 → 合并文档

把「语雀 PRD 预览链接 / Axure index.html URL」变成需求目录里的结构化文档，
串起三段确定性代码：

  1. 镜像（1-prd-analysis/vendor/yuque-axure-fetch）：借本机已登录浏览器的登录态，
     解析语雀预览页 iframe 里的真实 Axure index.html，下载静态资源到
     requirements/<REQ-xxx>/source/prd/；
  2. 归一化（1-prd-analysis/prd_normalize.py）：逐页按 data.js 坐标还原阅读顺序，
     表格 / 弹窗结构化，产出 <page>.normalized.md；
  3. 合并：按 Axure 导航顺序合并为一份 source/prd.normalized.md（本工具链
     的最终交付文档），并写 source/prd.pages.yaml 登记页面清单。

不渲染任何 HTML 产物（与 rrzu 原工具的差异：裁掉 navigation.html / 报告）。

用法：
  python 1-prd-analysis/prd_fetch.py --url <语雀预览链接或axure index.html URL> --req REQ-002
  python 1-prd-analysis/prd_fetch.py --url <url> --req REQ-002 --browser edge --node <node路径>
  python 1-prd-analysis/prd_fetch.py --req REQ-002 --skip-mirror     # 复用已有 source/prd/ 镜像，只归一化+合并

前置条件（镜像阶段）：本机 Chrome/Edge 已登录语雀并开启远程调试
（chrome://inspect/#remote-debugging 勾选 Allow remote debugging）；Node.js >= 22。

配置：项目根 config.yaml 的 prdFetch 段可设默认 browser / cdpProxyPort（CLI 优先）。

退出码：0 成功；1 镜像或归一化失败；2 用法错误。
"""

import argparse
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone, timedelta
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
MODULE_DIR = Path(__file__).resolve().parent
MIRROR_SCRIPT = MODULE_DIR / "vendor" / "yuque-axure-fetch" / "scripts" / "mirror-axure-html.mjs"
NORMALIZE_SCRIPT = MODULE_DIR / "prd_normalize.py"

AXURE_INDEX_RE = re.compile(r"^https?://axure\.nlark\.com/.*/index\.html(?:[?#].*)?$", re.I)

TZ_CN = timezone(timedelta(hours=8))

# 保真生成阶段的唯一顺序；抓取/归一化旧行为保持不变，后续编排器可复用该常量。
FACT_PIPELINE_STAGES = [
    "fetch", "axure_facts", "visual_extract", "semantic_validate",
    "generate", "schema_validate", "delivery_summary",
]


def load_config() -> dict:
    cfg_path = ROOT / "config.yaml"
    if not cfg_path.exists():
        return {}
    try:
        return yaml.safe_load(cfg_path.read_text(encoding="utf-8")) or {}
    except Exception as e:
        print(f"警告：config.yaml 解析失败，忽略：{e}", file=sys.stderr)
        return {}


def resolve_node(cli_node: str | None) -> str | None:
    """node 可执行文件：--node > $PRD_FETCH_NODE > PATH 里的 node。"""
    for candidate in (cli_node, os.environ.get("PRD_FETCH_NODE"), shutil.which("node")):
        if candidate:
            return candidate
    return None


def run(cmd, env=None, timeout=600) -> int:
    """运行子进程并透传输出（逐行打印，避免中文编码问题）。"""
    proc = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env, text=True, encoding="utf-8", errors="replace"
    )
    for line in proc.stdout:
        print("  " + line.rstrip())
    proc.wait(timeout=timeout)
    return proc.returncode


def parse_mirror_manifest(manifest_path: Path) -> dict:
    """解析 mirror-manifest.txt → {index_url, pages, missing_html_refs}。"""
    result = {"index_url": "", "pages": [], "missing_html_refs": -1}
    section = None
    for raw in manifest_path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if line.startswith("index_url="):
            result["index_url"] = line.split("=", 1)[1]
        elif line.startswith("missing_html_refs="):
            result["missing_html_refs"] = int(line.split("=", 1)[1])
        elif line.startswith("["):
            section = line.strip("[]")
        elif section == "pages" and line:
            result["pages"].append(line)
    return result


def page_title(page_file: str) -> str:
    return Path(page_file).stem.replace("_", " ")


def merge_pages(prd_dir: Path, pages: list[str], req_id: str, index_url: str) -> Path:
    """按导航顺序合并各页 normalized.md → source/prd.normalized.md。"""
    parts = [
        f"# PRD 归一化文档（{req_id}）",
        "",
        f"- 来源：{index_url or '本地镜像（--skip-mirror）'}",
        f"- 生成时间：{datetime.now(TZ_CN).isoformat(timespec='seconds')}",
        f"- 页面数：{len(pages)}",
        "",
    ]
    for page in pages:
        md_path = prd_dir / (Path(page).stem + ".normalized.md")
        parts.append(f"---\n\n# 页面：{page_title(page)}\n\n> 源文件：`{page}`\n")
        if md_path.exists():
            # 页内图片路径相对 prd/，合并文档在 source/ 层，需补前缀
            content = md_path.read_text(encoding="utf-8").strip()
            # 兼容两种标记：[图片] 与 [图片·画布外]（y<0 的参考图，见 prd_normalize）
            content = re.sub(r"(\[图片(?:·画布外)?\]) images/", r"\1 prd/images/", content)
            parts.append(content + "\n")
        else:
            parts.append("_（归一化失败或无内容）_\n")
    out = prd_dir.parent / "prd.normalized.md"
    out.write_text("\n".join(parts), encoding="utf-8")
    return out


def write_pages_yaml(prd_dir: Path, pages: list[str], req_id: str, index_url: str) -> Path:
    """登记页面清单（机读）：归一化文件、事实源文件、字段数和内容图片。"""
    entries = []
    for page in pages:
        stem = Path(page).stem
        fields_yaml = prd_dir / f"{stem}.fields.yaml"
        n_fields, images, off_canvas = 0, [], []
        if fields_yaml.exists():
            try:
                data = yaml.safe_load(fields_yaml.read_text(encoding="utf-8")) or {}
                n_fields = len(data.get("fields") or [])
                images = data.get("source", {}).get("images") or []
                # 画布外参考图（y<0 的内容大图）：保留在 images 内，另行标记不采信
                off_canvas = data.get("source", {}).get("offCanvasImages") or []
            except Exception:
                pass
        entry = {
            "page": page,
            "title": page_title(page),
            "normalized": f"prd/{stem}.normalized.md",
            "facts": f"prd/{stem}.facts.yaml",
            "fields": n_fields,
            "images": images,
        }
        if off_canvas:
            entry["offCanvasImages"] = off_canvas
        entries.append(entry)
    out = prd_dir.parent / "prd.pages.yaml"
    payload = {
        "reqId": req_id,
        "source": {"kind": "axure-yuque", "indexUrl": index_url},
        "fetchedAt": datetime.now(TZ_CN).isoformat(timespec="seconds"),
        "pages": entries,
    }
    out.write_text(yaml.safe_dump(payload, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return out


def register_manifest(req_dir: Path, req_id: str) -> None:
    """把 source/prd 资产登记进 manifest.yaml（不存在则创建最小骨架）。"""
    manifest_path = req_dir / "manifest.yaml"
    if manifest_path.exists():
        manifest = yaml.safe_load(manifest_path.read_text(encoding="utf-8")) or {}
    else:
        manifest = {
            "reqId": req_id,
            "title": "",
            "createdAt": datetime.now(TZ_CN).isoformat(timespec="seconds"),
            "tools": ["1-prd-analysis"],
            "assets": {"source": [], "requirement": [], "testcases": [], "impact": [],
                       "review": [], "automation": [], "coverage": []},
        }
    assets = manifest.setdefault("assets", {})
    sources = assets.setdefault("source", [])
    for item in ("prd/", "prd.normalized.md", "prd.pages.yaml"):
        if item not in sources:
            sources.append(item)
    fidelity = manifest.setdefault("fidelity", {})
    fidelity.setdefault("pipeline", list(FACT_PIPELINE_STAGES))
    fidelity.setdefault("assets", {})
    fidelity.setdefault("conflicts", [])
    manifest_path.write_text(
        yaml.safe_dump(manifest, allow_unicode=True, sort_keys=False), encoding="utf-8"
    )


def main():
    parser = argparse.ArgumentParser(description="语雀 PRD 获取编排：镜像 → 归一化 → 合并文档")
    parser.add_argument("--url", help="语雀预览链接或 Axure index.html URL（--skip-mirror 时可省略）")
    parser.add_argument(
        "--req",
        required=True,
        help="新需求名称 suffix（如 order_lock）；已有 REQ-* 目录可用于 --skip-mirror",
    )
    parser.add_argument("--browser", help="auto | chrome | edge（默认取 config.yaml prdFetch.browser 或 auto）")
    parser.add_argument("--node", help="Node.js 可执行文件路径（默认 $PRD_FETCH_NODE 或 PATH 里的 node，需 >= 22）")
    parser.add_argument("--skip-mirror", action="store_true", help="跳过镜像，复用已有 source/prd/（只归一化+合并）")
    args = parser.parse_args()

    cfg = load_config()
    fetch_cfg = (cfg.get("prdFetch") or {}) if isinstance(cfg, dict) else {}
    browser = args.browser or fetch_cfg.get("browser") or "auto"
    proxy_port = str(fetch_cfg.get("cdpProxyPort") or os.environ.get("CDP_PROXY_PORT") or "3456")

    req_root = Path(cfg.get("requirementsRoot") or "requirements") if isinstance(cfg, dict) else Path("requirements")
    if not req_root.is_absolute():
        req_root = ROOT / req_root
    try:
        from app.workflow.requirement_ids import requirement_id_for_new_request
    except ImportError:
        from workflow.requirement_ids import requirement_id_for_new_request
    try:
        requirement_id = requirement_id_for_new_request(
            args.req,
            requirements_root=req_root,
        )
    except ValueError as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 2
    if not args.skip_mirror and not args.url:
        print("错误：需要 --url（或用 --skip-mirror 复用已有镜像）", file=sys.stderr)
        return 2

    req_dir = req_root / requirement_id
    prd_dir = req_dir / "source" / "prd"

    node = resolve_node(args.node)

    # ── 1. 镜像 ──────────────────────────────────────────────
    index_url = ""
    if args.skip_mirror:
        if not prd_dir.exists():
            print(f"错误：--skip-mirror 但镜像目录不存在：{prd_dir}", file=sys.stderr)
            return 2
        print(f"跳过镜像，复用已有目录：{prd_dir}")
    else:
        if not node:
            print("错误：未找到 Node.js（>= 22）。用 --node 指定，或设环境变量 PRD_FETCH_NODE", file=sys.stderr)
            return 2
        is_index = bool(AXURE_INDEX_RE.match(args.url))
        prd_dir.mkdir(parents=True, exist_ok=True)
        print(f"== 镜像 → {prd_dir}")
        env = {**os.environ, "CDP_PROXY_PORT": proxy_port, "YUQUE_CDP_BROWSER": browser}
        cmd = [node, str(MIRROR_SCRIPT),
               "--index-url" if is_index else "--preview-url", args.url,
               "--browser", browser, "--output-dir", str(prd_dir)]
        rc = run(cmd, env=env)
        if rc != 0:
            print(f"错误：镜像失败（退出码 {rc}）。若提示浏览器未开远程调试，"
                  "请到 chrome://inspect/#remote-debugging 勾选 Allow remote debugging 后重试", file=sys.stderr)
            return 1

    # ── 2. 解析镜像清单 ──────────────────────────────────────
    manifest_path = prd_dir / "mirror-manifest.txt"
    if manifest_path.exists():
        mirror = parse_mirror_manifest(manifest_path)
        pages, index_url = mirror["pages"], mirror["index_url"]
        if mirror["missing_html_refs"] != 0:
            print(f"警告：missing_html_refs={mirror['missing_html_refs']}（期望 0），见 {manifest_path}", file=sys.stderr)
    else:
        # 无镜像清单（手工放入的 Axure 导出）：按目录里的页面 HTML 兜底
        pages = sorted(p.name for p in prd_dir.glob("*.html")
                       if p.name.lower() not in ("index.html", "navigation.html"))
        print(f"提示：未找到 mirror-manifest.txt，按目录内页面 HTML 处理（{len(pages)} 页）")
    if not pages:
        print("错误：镜像里没有发现任何页面", file=sys.stderr)
        return 1

    # ── 3. 逐页归一化 ────────────────────────────────────────
    python = sys.executable
    failed = []
    for i, page in enumerate(pages, 1):
        page_path = prd_dir / page
        if not page_path.exists():
            print(f"  跳过（文件缺失）：{page}")
            failed.append(page)
            continue
        print(f"== [{i}/{len(pages)}] 归一化 {page}")
        rc = run([python, str(NORMALIZE_SCRIPT), str(page_path), "-o", str(prd_dir)])
        if rc != 0:
            print(f"警告：{page} 归一化失败（退出码 {rc}）", file=sys.stderr)
            failed.append(page)

    # ── 4. 合并文档 + 登记 ───────────────────────────────────
    merged = merge_pages(prd_dir, pages, requirement_id, index_url)
    pages_yaml = write_pages_yaml(prd_dir, pages, requirement_id, index_url)
    register_manifest(req_dir, requirement_id)

    print()
    print(f"完成：{len(pages) - len(failed)}/{len(pages)} 页归一化成功")
    print(f"  合并文档 → {merged}")
    print(f"  页面清单 → {pages_yaml}")
    if failed:
        print(f"  失败页面：{', '.join(failed)}", file=sys.stderr)
    print(f"  下一步：m1 skill 消费 {merged} 产出 REQ-/TC-")
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
