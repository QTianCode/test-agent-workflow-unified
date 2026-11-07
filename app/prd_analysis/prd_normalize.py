#!/usr/bin/env python3
"""1-prd-analysis/prd_normalize.py — HTML PRD 归一化

把 HTML PRD（飞书/语雀/Confluence/Word 导出/Axure）归一化为结构化中间产物，供工具 ①（1-prd-analysis）skill 消费：

  1. 结构抽取：剥离 style/script 等噪音，保留标题层级、段落、列表、表格 → Markdown
  2. 表格结构化：字段说明表 → requirement.fields（name/type/required/rules）
  3. 溯源引用：保留 PRD 路径、章节号、图片路径 → requirement.source

边界：图片视觉理解（原型图 → 页面元素清单）需要调用视觉模型（qwen3-vl-flash），
属「代码 + 模型调用」，在 m1 skill 层编排；本工具只负责收集原图路径到 source.images。

用法：
  python 1-prd-analysis/prd_normalize.py <input.html> [-o <out_dir>]

输出（写到 out_dir，默认与输入同目录）：
  <stem>.normalized.md   结构化 Markdown（人读）
  <stem>.fields.yaml     字段清单 + 溯源（机读，对齐 requirement.fields / source）

依赖：beautifulsoup4 + lxml + pyyaml（见 1-prd-analysis/requirements.txt）。
"""

import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

from bs4 import BeautifulSoup
import yaml

try:
    from .fact_model import FactBundle, build_source_elements, write_facts_yaml
except ImportError:
    from fact_model import FactBundle, build_source_elements, write_facts_yaml

# 模块目录，用于定位内置的 Axure 抽取脚本。
MODULE_DIR = Path(__file__).resolve().parent

# 噪音标签：剥离后不影响语义
NOISE_TAGS = {"script", "style", "noscript", "meta", "link", "svg", "iframe", "button"}

# 表格表头列名 → 字段属性的启发式关键词（确定性规则，不依赖 AI）
COLUMN_KEYWORDS = {
    "name": ["字段", "名称", "参数", "字段名", "参数名", "属性", "列名", "key", "field", "name"],
    "type": ["类型", "数据类型", "type"],
    "required": ["必填", "是否必填", "必须", "非空", "required"],
    "rules": ["规则", "校验", "说明", "备注", "描述", "格式", "约束", "限制", "规则", "rules", "desc"],
}

# required 列取值 → 布尔
TRUE_WORDS = ("是", "必", "必填", "必须", "非空", "y", "yes", "true", "1", "required", "√", "✓")
FALSE_WORDS = ("否", "可", "可选", "选填", "非", "n", "no", "false", "0", "空", "×", "✗")

# 内容大图的两种标记：正常图 / 画布上沿之外的参考图（y<0）
IMAGE_MARK = "[图片]"
OFF_CANVAS_MARK = "[图片·画布外]"


def classify_column(header_text):
    """按表头文字把列归到 name/type/required/rules 之一；匹配不到返回 None。"""
    text = (header_text or "").strip().lower()
    for field, keywords in COLUMN_KEYWORDS.items():
        for kw in keywords:
            if kw in text:
                return field
    return None


def parse_required(cell_text):
    """把 required 列的取值解析为布尔；无法判定返回 None。"""
    t = (cell_text or "").strip().lower()
    if not t:
        return None
    for w in TRUE_WORDS:
        if t == w or t.startswith(w):
            return True
    for w in FALSE_WORDS:
        if t == w or t.startswith(w):
            return False
    return None


def _text_of(tag):
    return tag.get_text(" ", strip=True)


def _cell_text(td):
    return re.sub(r"\s+", " ", _text_of(td)).strip()


def _render_table(table) -> str:
    """表格 → Markdown 表格。"""
    rows = []
    for tr in table.find_all("tr"):
        cells = [c for c in tr.find_all(["th", "td"])]
        rows.append([_cell_text(c) for c in cells])
    if not rows:
        return ""
    width = max(len(r) for r in rows)
    out = []
    for i, row in enumerate(rows):
        row = row + [""] * (width - len(row))
        out.append("| " + " | ".join(row) + " |")
        if i == 0:
            out.append("|" + "|".join([" --- "] * width) + "|")
    return "\n".join(out) + "\n"


def _render(node, out, list_depth):
    """递归渲染常见语义标签为 Markdown 行。"""
    if node.name is None:  # 文本节点（NavigableString）
        return
    if node.name in NOISE_TAGS:
        return

    if node.name in {"h1", "h2", "h3", "h4", "h5", "h6"}:
        level = int(node.name[1])
        text = _text_of(node)
        if text:
            out.append("#" * level + " " + text)
    elif node.name == "p":
        text = _text_of(node)
        if text:
            out.append(text)
        for img in node.find_all("img"):
            src = img.get("src") or img.get("data-src") or ""
            if src:
                out.append(f"[图片] {src}")
    elif node.name == "li":
        text = _text_of(node)
        if text:
            out.append("  " * list_depth + "- " + text)
    elif node.name in {"ul", "ol"}:
        for li in node.find_all("li", recursive=False):
            _render(li, out, list_depth)
        # 直接子 li 已处理，避免再进通用分支重复
        return
    elif node.name == "table":
        out.append(_render_table(node).rstrip())
    elif node.name == "img":
        src = node.get("src") or node.get("data-src") or ""
        if src:
            out.append(f"[图片] {src}")
    elif node.name == "br":
        out.append("")
    elif node.name in {"div", "section", "article", "main", "body", "html", "td", "th", "tr", "thead", "tbody", "span", "a", "strong", "b", "em", "i", "code", "pre", "blockquote"}:
        # 容器/内联标签：递归子节点（td/th 的文本已在表格处理，这里兜底递归）
        for child in node.children:
            _render(child, out, list_depth)
    else:
        # 其他标签：递归子节点，保留文本
        for child in node.children:
            _render(child, out, list_depth)


def html_to_markdown(soup) -> str:
    body = soup.body or soup
    lines = []
    for child in body.children:
        _render(child, lines, 0)
    # 压缩连续空行
    md = "\n".join(lines)
    md = re.sub(r"\n{3,}", "\n\n", md)
    return md.strip() + "\n"


def extract_tables(soup):
    """遍历所有表格，尝试把字段说明表结构化为 fields；非字段表保留 Markdown 原文。"""
    fields = []
    leftover_tables = []
    for table in soup.find_all("table"):
        trs = table.find_all("tr")
        if not trs:
            continue
        # 表头：优先 th，否则第一行 td
        header_row = trs[0]
        headers = [c for c in header_row.find_all(["th", "td"])]
        header_texts = [_cell_text(c) for c in headers]
        col_map = [classify_column(h) for h in header_texts]

        # 至少要有 name 列 + 至少一列其他字段，才视为字段表
        if "name" not in col_map:
            leftover_tables.append(_render_table(table))
            continue

        name_idx = col_map.index("name")
        for tr in trs[1:]:
            cells = tr.find_all(["th", "td"])
            if not cells or len(cells) <= name_idx:
                continue
            row_texts = [_cell_text(c) for c in cells]
            name = row_texts[name_idx]
            if not name:
                continue
            field = {"name": name}
            for idx, col in enumerate(col_map):
                if idx == name_idx or col is None:
                    continue
                if idx >= len(row_texts):
                    continue
                val = row_texts[idx]
                if col == "type":
                    if val:
                        field["type"] = val
                elif col == "required":
                    b = parse_required(val)
                    if b is not None:
                        field["required"] = b
                elif col == "rules":
                    if val:
                        field["rules"] = val
            fields.append(field)

    return fields, leftover_tables


def collect_source(soup, input_path) -> dict:
    """收集溯源信息：PRD 类型、路径、图片列表。"""
    images = []
    for img in soup.find_all("img"):
        src = img.get("src") or img.get("data-src") or ""
        if src and src not in images:
            images.append(src)
    return {
        "kind": "html",
        "path": str(input_path),
        "images": images,
    }


# ── Axure 原型适配 ─────────────────────────────────────────────
# Axure 导出的 HTML 是「原型型」：元件文字在 HTML 的 div#uN_text，位置坐标在
# files/<page>/data.js（混淆 JS）。两者靠 uN 索引对应。下面是检测与归一化逻辑。

def detect_axure(soup, input_path) -> bool:
    """检测是否为 Axure 导出的 HTML。"""
    if soup.select_one(".ax_default"):
        return True
    data_js = input_path.parent / "files" / input_path.stem / "data.js"
    return data_js.exists()


def _is_decorative(row) -> bool:
    """判断 Axure 元件是否为装饰（连接符 / 无文字图片 / 序号标记）。"""
    text = row["text"].strip()
    img = row["img"]
    if row["type"] == "connector":
        return True
    if not text:
        # 无文字的图片：底图 / 图标 / 连接线等装饰
        return bool(img)
    # 纯数字文字 + svg：水滴序号标记
    if img and img.lower().endswith(".svg") and re.fullmatch(r"\d+", text):
        return True
    return False


def _render_axure_table(table_obj, widgets):
    """把 Axure table 对象还原成 Markdown 表格。返回 (markdown 或 None, 字段列表)。"""
    cells = table_obj.get("cells") or []
    if not cells:
        return None, []
    # 按 y 分组（行），每行内按 x 排序（列）
    rows_by_y = {}
    for c in cells:
        y = c.get("y") or 0
        x = c.get("x") or 0
        rows_by_y.setdefault(y, []).append((x, c.get("scriptId")))
    grid = []
    for y in sorted(rows_by_y.keys()):
        row = [
            widgets.get(sid, {}).get("text", "").strip()
            for (x, sid) in sorted(rows_by_y[y], key=lambda t: t[0])
        ]
        if any(row):
            grid.append(row)
    if not grid:
        return None, []
    ncol = max(len(r) for r in grid)
    header = (grid[0] + [""] * ncol)[:ncol]
    lines = ["| " + " | ".join(header) + " |", "|" + "|".join([" --- "] * ncol) + "|"]
    for r in grid[1:]:
        r = (r + [""] * ncol)[:ncol]
        lines.append("| " + " | ".join(r) + " |")
    return "\n".join(lines), []


def mark_off_canvas_images(source_elements, image_rows) -> int:
    """把「内容大图 + y<0」的画布外标记写进事实源元件，返回被标记的元件数。

    只认 image_rows（内容大图：非 svg、无文字、尺寸达阈值）里的图。
    不能泛化到所有负坐标元件——Axure 常把界面状态面板（含 svg 图标、
    radioButton 底图）摆在 y<0，那些是真实界面元素。
    """
    targets = {
        "source/prd/" + str(row["img"]).replace("\\", "/")
        for row in image_rows
        if row.get("off")
    }
    if not targets:
        return 0
    marked = 0
    for element in source_elements:
        ref = str(element.get("image") or "").replace("\\", "/")
        if ref and ref in targets:
            element["offCanvas"] = True
            element["canvasNote"] = (
                "位于画布上沿之外（y<0）的内容大图，视为画布外参考图；"
                "默认不作为 UI 事实来源，需人工确认用途"
            )
            marked += 1
    return marked


def normalize_axure(input_path, soup, out_dir) -> int:
    """Axure 分支：文字（HTML）+ 位置（data.js）→ 按 y 坐标还原阅读顺序。"""
    # 1. 从 HTML 提取每个 uN 元件的文字与图片（key 用 scriptId "uN"，与 data.js 的 objectPaths 对应）
    widgets = {}
    for div in soup.select("div[id^='u']"):
        sid = div.get("id", "")
        if not re.fullmatch(r"u\d+", sid):
            continue
        text_el = div.select_one(f"[id='{sid}_text']")
        if text_el:
            # 保留 p/li 的段落结构：每段一行，避免多段文字被压成一行
            parts = [el.get_text(" ", strip=True) for el in text_el.find_all(["p", "li"])]
            parts = [p for p in parts if p]
            text = "\n".join(parts) if parts else text_el.get_text(" ", strip=True)
        else:
            text = ""
        img = div.select_one("img")
        widgets[sid] = {"text": text, "img": img.get("src") if img else ""}

    # 2. 用 Node 执行 data.js，拿每个元件的 type / 坐标
    data_js = input_path.parent / "files" / input_path.stem / "data.js"
    if not data_js.exists():
        print(f"  警告：未找到 {data_js}，退化为普通 HTML 处理", file=sys.stderr)
        return -1  # 信号：走普通 HTML 分支
    node = shutil.which("node")
    if not node:
        print("  错误：Axure 适配需要 Node.js（执行 data.js），但 PATH 里未找到 node", file=sys.stderr)
        return 2
    axure_dump_js = MODULE_DIR / "axure_dump.js"
    proc = subprocess.run([node, str(axure_dump_js), str(data_js)], capture_output=True, text=True)
    if proc.returncode != 0:
        print(f"  错误：执行 axure_dump.js 失败：{proc.stderr.strip()}", file=sys.stderr)
        return 2
    objects = json.loads(proc.stdout)

    # 保留可审计的 Axure 源定位：层级元件的叶子节点带上所属 layer，
    # 表格仍保留原始 cells；Markdown 输出继续走下方兼容路径。
    source_objects = []
    for obj in objects:
        if obj.get("type") in ("layer", "group"):
            layer_ref = obj.get("scriptId") or "default"
            source_objects.append({**obj, "layer": layer_ref, "state": obj.get("state") or "default"})
            for child in obj.get("children") or []:
                source_objects.append({
                    **child,
                    "layer": layer_ref,
                    "state": child.get("state") or obj.get("state") or "default",
                })
        else:
            source_objects.append({**obj, "layer": obj.get("layer") or "default", "state": obj.get("state") or "default"})

    # 3. 分离 table / layer / 普通元件；table 还原表格，layer 归为弹窗区块
    tables = []
    layers = []
    rows = []
    for obj in objects:
        if obj.get("type") == "table":
            tables.append(obj)
            continue
        if obj.get("type") in ("layer", "group"):
            layers.append(obj)
            continue
        w = widgets.get(obj.get("scriptId"), {"text": "", "img": ""})
        rows.append({**obj, "text": w["text"], "img": w["img"]})

    # 3.5 内容大图收集（在装饰过滤之前）：纯图片元件（无文字、非 svg）若尺寸达到
    #     阈值，视为原型截图/参考图（如商品详情页截图），按 y 序插入文档。
    #     阈值经验值：手机原型截图宽约 300-500px，图标/装饰通常 < 60px。
    #     offCanvas：内容大图的 y 为负，说明它被摆在画布上沿之外——Axure 预览时
    #     不可见，但镜像脚本仍会下载、归一化仍会遍历到。这类图多为竞品/视觉参考，
    #     只做标记、不做静默丢弃（保留可追溯性）。注意：不能泛化到所有负坐标元件，
    #     Axure 常把界面状态面板（含 svg 图标、radioButton 底图）也摆在 y<0。
    IMAGE_MIN_SIZE = 150
    image_rows = []
    for r in rows:
        if r["text"].strip():
            continue
        img = r["img"]
        if not img or img.lower().endswith(".svg"):
            continue
        if (r.get("w") or 0) >= IMAGE_MIN_SIZE or (r.get("h") or 0) >= IMAGE_MIN_SIZE:
            image_rows.append({
                "y": r["y"] if r["y"] is not None else 10**9,
                "img": img,
                "off": r.get("y") is not None and r["y"] < 0,
            })

    rows = [r for r in rows if not _is_decorative(r)]
    rows.sort(key=lambda r: (r["y"] if r["y"] is not None else 10**9, r["x"] if r["x"] is not None else 10**9))

    # 4. 输出：文字（含编号标题）+ 表格 + 弹窗统一按 y 坐标排序
    blocks = []
    for r in rows:
        text = r["text"].strip()
        if not text:
            continue
        y = r["y"] if r["y"] is not None else 10**9
        # 多段文字按行拆分，每行独立识别编号标题（如「1、筛选项」「2. 列表」）
        for line in text.split("\n"):
            line = line.strip()
            if not line:
                continue
            kind = "heading" if re.match(r"^\d+[、.．)）]", line) else "text"
            blocks.append({"y": y, "kind": kind, "content": line})
    for t in tables:
        md, _ = _render_axure_table(t, widgets)
        if md:
            blocks.append({"y": t.get("y") if t.get("y") is not None else 10**9, "kind": "table", "content": md})
    for L in layers:
        items = []
        for c in L.get("children", []):
            w = widgets.get(c.get("scriptId"), {"text": "", "img": ""})
            text = w["text"].strip()
            if text:
                items.append({"y": c.get("y") if c.get("y") is not None else 10**9, "content": text})
        if items:
            items.sort(key=lambda b: b["y"])
            title = items[0]["content"]
            title = title if len(title) <= 18 else title[:18] + "…"
            content = f"【弹窗：{title}】\n" + "\n".join(i["content"] for i in items)
            blocks.append({"y": items[0]["y"], "kind": "layer", "content": content})
    for ir in image_rows:
        marker = OFF_CANVAS_MARK if ir["off"] else IMAGE_MARK
        blocks.append({"y": ir["y"], "kind": "image", "content": f"{marker} {ir['img']}"})
    blocks.sort(key=lambda b: b["y"])

    md_lines = []
    for b in blocks:
        if b["kind"] == "heading":
            md_lines.append("## " + b["content"])
        else:
            md_lines.append(b["content"])
        if b["kind"] in ("table", "layer", "heading", "image"):
            md_lines.append("")

    content_images = []
    off_canvas_images = []
    for ir in image_rows:
        if ir["img"] not in content_images:
            content_images.append(ir["img"])
            if ir["off"]:
                off_canvas_images.append(ir["img"])

    markdown = "\n".join(md_lines) + "\n" if md_lines else ""

    result = {
        "source": {
            "kind": "axure",
            "path": str(input_path),
            "images": content_images,
            # 画布外内容大图：保留在 images 里以便追溯，另行标记不采信
            "offCanvasImages": off_canvas_images,
        },
        "fields": [],
    }
    md_path = out_dir / f"{input_path.stem}.normalized.md"
    md_path.write_text(markdown, encoding="utf-8")
    yaml_path = out_dir / f"{input_path.stem}.fields.yaml"
    yaml_path.write_text(
        yaml.safe_dump(result, allow_unicode=True, sort_keys=False, default_flow_style=False),
        encoding="utf-8",
    )

    source_elements = build_source_elements(input_path.stem, widgets, source_objects)
    off_canvas_marked = mark_off_canvas_images(source_elements, image_rows)
    facts_path = out_dir / f"{input_path.stem}.facts.yaml"
    write_facts_yaml(
        FactBundle(
            sources=source_elements,
            images=[f"source/prd/{item}" if item.startswith("images/") else item for item in content_images],
        ),
        facts_path,
    )

    print(f"归一化完成（Axure）：{input_path.name}")
    print(f"  结构化 Markdown → {md_path}（{len(rows)} 个内容元件，按坐标排序）")
    print(f"  字段清单        → {yaml_path}")
    print(f"  事实源定位      → {facts_path}（{len(source_elements)} 个 Axure 元件）")
    print(f"  内容图片        → {len(content_images)} 张（已过滤连接符/序号标记/底图等装饰）")
    if off_canvas_images:
        print(
            f"  画布外参考图    → {len(off_canvas_images)} 张（y<0，已标记 offCanvas，默认不采信；"
            f"事实源已标记 {off_canvas_marked} 个元件）"
        )
    return 0


def main():
    parser = argparse.ArgumentParser(description="HTML PRD 归一化：结构抽取 + 表格字段提取 + 溯源")
    parser.add_argument("input", help="HTML PRD 文件路径")
    parser.add_argument("-o", "--out-dir", help="输出目录（默认与输入同目录）")
    args = parser.parse_args()

    input_path = Path(args.input)
    if not input_path.exists():
        print(f"错误：文件不存在 {input_path}", file=sys.stderr)
        return 2

    html = input_path.read_text(encoding="utf-8", errors="ignore")
    soup = BeautifulSoup(html, "lxml")

    out_dir = Path(args.out_dir) if args.out_dir else input_path.parent
    out_dir.mkdir(parents=True, exist_ok=True)

    # Axure 原型分支：文字在 HTML、位置在 data.js，按坐标还原阅读顺序
    if detect_axure(soup, input_path):
        rc = normalize_axure(input_path, soup, out_dir)
        if rc != -1:
            return rc
        # rc == -1：检测到 ax_default 但无 data.js，退化普通 HTML 处理

    markdown = html_to_markdown(soup)
    fields, leftover_tables = extract_tables(soup)
    source = collect_source(soup, input_path)

    md_path = out_dir / f"{input_path.stem}.normalized.md"
    md_path.write_text(markdown, encoding="utf-8")

    result = {"source": source, "fields": fields}
    yaml_path = out_dir / f"{input_path.stem}.fields.yaml"
    yaml_path.write_text(
        yaml.safe_dump(result, allow_unicode=True, sort_keys=False, default_flow_style=False),
        encoding="utf-8",
    )

    print(f"归一化完成：{input_path.name}")
    print(f"  结构化 Markdown → {md_path}")
    print(f"  字段清单        → {yaml_path}（提取 {len(fields)} 个字段）")
    print(f"  图片溯源        → {len(source['images'])} 张原图")
    if leftover_tables:
        print(f"  注意：{len(leftover_tables)} 个表格非字段表（无「字段名」列），已按原文保留在 Markdown 中")
    return 0


if __name__ == "__main__":
    sys.exit(main())
