# PRD 分析：证据包 + Agent 终稿 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让工具①的语义归纳由 Agent 完成、代码只做证据装配与确定性校验，并把模板产物与终稿物理隔离。

**Architecture:** 代码新增 `evidence_pack` 生成 `.draft/evidence.json` 与 DRAFT 骨架；`semantic_assets` 收缩为只产资产外壳（内容字段置空、`analysisStatus: draft`）；Agent 按重写的 `SKILL.md` 撰写 `requirement/需求分析汇总.md` 并填写资产内容；`prd_gate` 新增 5 类确定性阻断项与 3 类告警，按"资产是否带 `analysisStatus`"区分 Agent 目录与存量目录。

**Tech Stack:** Python 3.10、PyYAML、jsonschema、pytest

**规格：** `docs/superpowers/specs/2026-11-10-prd-agent-authoring-design.md`

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `app/prd_analysis/evidence_pack.py`（新建） | 证据索引 + DRAFT 骨架，纯函数，不产业务结论 |
| `app/prd_analysis/semantic_assets.py`（收缩） | 资产外壳与 claim 归属；删除全部内容生成逻辑 |
| `app/prd_analysis/prd_gate.py`（扩展） | 5 阻断 + 3 告警 + legacy 降级 + 配置读取 |
| `app/workflow/service.py`（改） | 接线证据包；工具② 拒绝 draft |
| `agent/skills/prd-analysis/SKILL.md`（重写） | Agent 的角色、步骤、输出契约、自查清单 |
| `agent/skills/prd-analysis/examples/`（新建） | 黄金样板（旧项目 REQ-038 汇总） |

约束：`prd_gate.py` 由 `validate.py` 通过 `importlib` 按路径加载，**必须保持独立**，不得 `from app...` 导入；`evidence_pack.py` 可正常包内导入。

---

### Task 1: 公开 claim 加载入口

`evidence_pack` 需要复用现有的 claim 合并逻辑（facts.yaml + 归一化文本回补）。当前该函数是私有的 `_load_claims`。

**Files:**
- Modify: `app/prd_analysis/semantic_assets.py:240-269`
- Test: `tests/unit/test_claim_loader.py`（新建）

- [ ] **Step 1: 写失败测试**

创建 `tests/unit/test_claim_loader.py`：

```python
from pathlib import Path

import yaml

from app.prd_analysis import semantic_assets


def _fixture(req_dir: Path) -> Path:
    source = req_dir / "source" / "prd"
    source.mkdir(parents=True)
    (source / "p.facts.yaml").write_text(
        yaml.safe_dump(
            {
                "claims": [
                    {
                        "id": "C-001",
                        "text": "商家有责取消先进入履约中",
                        "classification": "fact",
                        "evidence": [
                            {
                                "type": "text",
                                "page": "p",
                                "source": "source/prd/p.normalized.md",
                                "quote": "商家有责取消先进入履约中",
                                "confidence": 1.0,
                            }
                        ],
                        "conflicts_with": [],
                    }
                ]
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )
    (source / "p.normalized.md").write_text("商家有责取消先进入履约中", encoding="utf-8")
    return source


def test_load_claims_is_public_and_keeps_legacy_alias(tmp_path: Path) -> None:
    source = _fixture(tmp_path / "REQ-T")

    claims = semantic_assets.load_claims(source)

    assert [item["id"] for item in claims] == ["C-001"]
    assert semantic_assets._load_claims is semantic_assets.load_claims
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_claim_loader.py
```

预期：`AttributeError: module 'app.prd_analysis.semantic_assets' has no attribute 'load_claims'`

- [ ] **Step 3: 重命名并保留别名**

在 `app/prd_analysis/semantic_assets.py` 中把 `def _load_claims(source_dir: Path)` 改名为 `def load_claims(source_dir: Path)`，函数体不变。函数定义结束后（原第 269 行之后）加一行注释与别名：

```python
# 兼容既有调用方（含测试）：旧名字继续指向同一函数。
_load_claims = load_claims
```

同文件 `build_semantic_assets` 内所有 `_load_claims(source_dir)` 调用改为 `load_claims(source_dir)`。

- [ ] **Step 4: 跑测试确认通过**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_claim_loader.py
```

预期：`1 passed`

- [ ] **Step 5: 提交**

```powershell
git add app/prd_analysis/semantic_assets.py tests/unit/test_claim_loader.py
git commit -m "refactor: expose claim loader for reuse by evidence pack"
```

---

### Task 2: evidence_pack 产出证据索引与 DRAFT 骨架

**Files:**
- Create: `app/prd_analysis/evidence_pack.py`
- Test: `tests/unit/test_evidence_pack.py`（新建）

- [ ] **Step 1: 写失败测试**

创建 `tests/unit/test_evidence_pack.py`：

```python
import json
from pathlib import Path

import yaml

from app.prd_analysis.evidence_pack import build_evidence_pack


def _fixture(req_dir: Path) -> None:
    source = req_dir / "source" / "prd"
    source.mkdir(parents=True)
    (req_dir / "source" / "prd.pages.yaml").write_text(
        yaml.safe_dump(
            {
                "reqId": "REQ-T",
                "source": {
                    "indexUrl": "https://example/index.html",
                    "fetchedAt": "2026-11-10T11:17:01+08:00",
                },
                "pages": [
                    {"page": "A页.html", "title": "A页", "images": [], "offCanvasImages": []},
                    {
                        "page": "B页.html",
                        "title": "B页",
                        "images": ["images/b/u1.png"],
                        "offCanvasImages": ["images/b/u1.png"],
                    },
                ],
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )
    claims = [
        ("C-001", "商家有责取消先进入履约中", "A页"),
        ("C-002", "赔偿金=首期租金¥1.00*30%=¥0.30", "B页"),
    ]
    for page in ("A页", "B页"):
        page_claims = [
            {
                "id": claim_id,
                "text": text,
                "classification": "fact",
                "evidence": [
                    {
                        "type": "text",
                        "page": page,
                        "source": f"source/prd/{page}.normalized.md",
                        "quote": text,
                        "confidence": 1.0,
                    }
                ],
                "conflicts_with": [],
            }
            for claim_id, text, claim_page in claims
            if claim_page == page
        ]
        (source / f"{page}.facts.yaml").write_text(
            yaml.safe_dump({"claims": page_claims}, allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
        (source / f"{page}.normalized.md").write_text(
            "\n".join(text for _cid, text, claim_page in claims if claim_page == page),
            encoding="utf-8",
        )
    (req_dir / "manifest.yaml").write_text("reqId: REQ-T\nassets: {}\n", encoding="utf-8")


def test_evidence_pack_indexes_pages_claims_and_quotes(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-T"
    _fixture(req_dir)

    pack = build_evidence_pack(req_dir)

    assert pack["reqId"] == "REQ-T"
    assert pack["factsHash"].startswith("sha256:")
    assert [page["title"] for page in pack["pages"]] == ["A页", "B页"]
    assert pack["pages"][1]["offCanvasImages"] == ["images/b/u1.png"]
    assert pack["pages"][0]["claimCount"] >= 1
    assert {"C-001", "C-002"} <= {claim["id"] for claim in pack["claims"]}

    lifecycle = next(claim for claim in pack["claims"] if claim["text"] == "商家有责取消先进入履约中")
    assert lifecycle["quotes"][0]["quote"] == "商家有责取消先进入履约中"
    assert lifecycle["quotes"][0]["source"] == "source/prd/A页.normalized.md"

    stats = pack["fetchStats"]
    assert stats["pages"] == 2
    assert stats["claims"] == len(pack["claims"])
    assert stats["images"] == 1
    assert stats["indexUrl"] == "https://example/index.html"


def test_evidence_pack_writes_draft_artifacts_without_business_copy(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-T"
    _fixture(req_dir)

    build_evidence_pack(req_dir)

    draft_dir = req_dir / "requirement" / ".draft"
    evidence = json.loads((draft_dir / "evidence.json").read_text(encoding="utf-8"))
    draft = (draft_dir / "需求分析汇总.draft.md").read_text(encoding="utf-8")

    assert evidence["reqId"] == "REQ-T"
    assert "DRAFT" in draft
    for chapter in (
        "需求背景",
        "核心功能",
        "交互流程",
        "数据设计",
        "异常场景处理",
        "验收标准",
        "技术风险与降级",
        "待确认项",
    ):
        assert chapter in draft
    assert "C-001" in draft
    assert "锁单保障" not in draft
    assert not (req_dir / "requirement" / "需求分析汇总.md").exists()
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_evidence_pack.py
```

预期：`ModuleNotFoundError: No module named 'app.prd_analysis.evidence_pack'`

- [ ] **Step 3: 实现 evidence_pack.py**

创建 `app/prd_analysis/evidence_pack.py`：

```python
"""Build the evidence pack and DRAFT skeleton handed to the authoring agent.

Deterministic: only indexes claims, pages and fetch metadata that already exist
under ``source/``. It never writes a business conclusion.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import yaml

try:
    from .semantic_assets import load_claims
except ImportError:  # 允许按路径加载
    from semantic_assets import load_claims


DRAFT_DIRNAME = ".draft"
EVIDENCE_FILENAME = "evidence.json"
DRAFT_SUMMARY_FILENAME = "需求分析汇总.draft.md"
_DRAFT_MARKER = "<!-- DRAFT：代码生成的骨架，不是交付物。 -->"

DRAFT_CHAPTERS: tuple[tuple[str, str], ...] = (
    ("需求背景", "说明业务目标、用户痛点与预期收益；收益尽量可量化。信息不足写“待确认”。"),
    ("核心功能", "按 功能|优先级|描述 归纳；保留关键文案与数值示例作为断言锚点。"),
    ("交互流程", "用文字或 Mermaid 描述状态流转；必须包含异常分支。"),
    ("数据设计", "列出字段、类型与校验规则；原型示例值不得写成固定规则。"),
    ("异常场景处理", "按 场景|触发条件|处理逻辑|用户提示 归纳。"),
    ("验收标准", "每条写成可判定的断言，行末标注（证据：C-xxx）。"),
    ("技术风险与降级", "列出资金、异步、重复触发等风险点及降级方案。"),
    ("待确认项", "逐条列出 PRD 未写清的口径，不藏不漏。"),
)


def build_evidence_pack(req_dir: str | Path) -> dict[str, Any]:
    """Write ``.draft/evidence.json`` and the DRAFT skeleton, then return the pack."""
    root = Path(req_dir)
    draft_dir = root / "requirement" / DRAFT_DIRNAME
    draft_dir.mkdir(parents=True, exist_ok=True)

    pages = _load_pages(root / "source" / "prd.pages.yaml")
    claims = load_claims(root / "source" / "prd")
    entries = [
        entry
        for entry in (_claim_entry(claim) for claim in claims)
        if entry["id"] and entry["text"]
    ]
    pack: dict[str, Any] = {
        "reqId": _req_id(root),
        "generatedAt": _now(),
        "factsHash": "sha256:" + _facts_hash(root / "source"),
        "fetchStats": _fetch_stats(root, pages, entries),
        "pages": [_page_entry(page, entries) for page in pages],
        "claims": entries,
        "conflicts": [entry for entry in entries if entry["classification"] == "conflict"],
    }

    (draft_dir / EVIDENCE_FILENAME).write_text(
        json.dumps(pack, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (draft_dir / DRAFT_SUMMARY_FILENAME).write_text(_draft_summary(pack), encoding="utf-8")
    return pack


def _now() -> str:
    return datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds")


def _load_mapping(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {}
    payload = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    return payload if isinstance(payload, dict) else {}


def _load_pages(path: Path) -> list[dict[str, Any]]:
    pages = _load_mapping(path).get("pages")
    if not isinstance(pages, list):
        return []
    return [page for page in pages if isinstance(page, dict)]


def _req_id(root: Path) -> str:
    return str(_load_mapping(root / "manifest.yaml").get("reqId") or root.name)


def _claim_entry(claim: dict[str, Any]) -> dict[str, Any]:
    evidence = [item for item in claim.get("evidence") or [] if isinstance(item, dict)]
    return {
        "id": str(claim.get("id") or ""),
        "text": str(claim.get("text") or "").strip(),
        "page": str(
            claim.get("page") or (evidence[0].get("page") if evidence else "") or ""
        ),
        "classification": str(claim.get("classification") or "fact"),
        "quotes": [
            {
                "page": str(item.get("page") or ""),
                "source": str(item.get("source") or ""),
                "quote": str(item.get("quote") or ""),
            }
            for item in evidence
            if item.get("quote")
        ],
    }


def _page_entry(page: dict[str, Any], entries: list[dict[str, Any]]) -> dict[str, Any]:
    title = str(page.get("title") or page.get("page") or "")
    return {
        "title": title,
        "claimCount": sum(1 for entry in entries if entry["page"] == title),
        "imageRefs": [str(item) for item in page.get("images") or []],
        "offCanvasImages": [str(item) for item in page.get("offCanvasImages") or []],
    }


def _fetch_stats(
    root: Path, pages: list[dict[str, Any]], entries: list[dict[str, Any]]
) -> dict[str, Any]:
    meta = _load_mapping(root / "source" / "prd.pages.yaml")
    source = meta.get("source")
    source = source if isinstance(source, dict) else {}
    return {
        "pages": len(pages),
        "claims": len(entries),
        "images": sum(len(page.get("images") or []) for page in pages),
        "offCanvasImages": sum(len(page.get("offCanvasImages") or []) for page in pages),
        "indexUrl": str(source.get("indexUrl") or ""),
        "fetchedAt": str(meta.get("fetchedAt") or ""),
    }


def _facts_hash(source_root: Path) -> str:
    digest = hashlib.sha256()
    if not source_root.exists():
        return digest.hexdigest()
    for path in sorted(source_root.rglob("*")):
        if not path.is_file():
            continue
        if path.suffix.lower() in {".png", ".jpg", ".jpeg", ".gif", ".svg", ".ico", ".webp"}:
            continue
        digest.update(str(path.relative_to(source_root)).replace("\\", "/").encode("utf-8"))
        digest.update(path.read_bytes())
    return digest.hexdigest()


def _draft_summary(pack: dict[str, Any]) -> str:
    stats = pack["fetchStats"]
    lines = [
        _DRAFT_MARKER,
        "# 需求分析汇总（DRAFT 骨架）",
        "",
        (
            f"> 需求 `{pack['reqId']}`｜页面 {stats['pages']}｜claim {stats['claims']}"
            f"｜图片 {stats['images']}｜画布外 {stats['offCanvasImages']}"
        ),
        (
            f"> 抓取：`{stats['indexUrl']}`（{stats['fetchedAt']}）"
            f"｜factsHash `{pack['factsHash']}`"
        ),
        "> 终稿请写到 `requirement/需求分析汇总.md`；本文件不提交、不交付。",
        "",
        "## 页面索引",
        "",
    ]
    for page in pack["pages"]:
        lines.append(f"- {page['title']}：{page['claimCount']} 条 claim")
    lines.append("")
    for chapter, hint in DRAFT_CHAPTERS:
        lines.extend(
            [
                f"## {chapter}",
                "",
                f"<!-- 归纳要求：{hint} -->",
                "",
                "（待撰写）",
                "",
            ]
        )
    lines.extend(
        [
            "## 可用 claim ID",
            "",
            "、".join(claim["id"] for claim in pack["claims"]) or "（无可用 claim）",
            "",
        ]
    )
    return "\n".join(lines)
```

- [ ] **Step 4: 跑测试确认通过**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_evidence_pack.py
```

预期：`2 passed`

- [ ] **Step 5: 提交**

```powershell
git add app/prd_analysis/evidence_pack.py tests/unit/test_evidence_pack.py
git commit -m "feat: build evidence pack and DRAFT skeleton for agent authoring"
```

---

### Task 3: semantic_assets 收缩为资产外壳

删除全部内容生成逻辑：`_acceptance_from_claims`、`_scenarios_from_claims`、`_scenario_type`、`_analysis_from_claims`、`_open_questions_from_claims`、`_risk_for_topic`、`_summary_from_claims`、`_summary`。资产改为空内容 + `analysisStatus: draft`，并新增未归类 claim 的兜底资产。

**Files:**
- Modify: `app/prd_analysis/semantic_assets.py:95-215`、`:290-546`
- Test: `tests/unit/test_semantic_analysis.py`（重写前两个测试）、`tests/integration/test_semantic_assets_fidelity.py`（重写）

- [ ] **Step 1: 改写测试为"外壳契约"**

用以下内容整体替换 `tests/unit/test_semantic_analysis.py`（`_write_fixture` 保持不变，仅替换两个测试函数）：

```python
def test_semantic_assets_are_shells_awaiting_agent(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-TEST"
    _write_fixture(req_dir)

    result = build_semantic_assets(req_dir)
    lifecycle = next(
        asset for asset in result["assets"]
        if asset["id"] == "asset-req-fulfillment-status"
    )

    assert lifecycle["claims"], "claim 归属必须保留"
    assert lifecycle["acceptance"] == []
    assert lifecycle["acceptanceRefs"] == []
    assert lifecycle["scenarios"] == []
    assert lifecycle["openQuestions"] == []
    assert lifecycle["analysisStatus"] == "draft"
    assert set(lifecycle["pendingAgent"]) >= {
        "acceptance",
        "scenarios",
        "openQuestions",
        "risk.rationale",
    }
    assert lifecycle["risk"]["businessImpact"] == "high"
    assert lifecycle["risk"]["rationale"] == []
    assert result["assets"]
    assert not (req_dir / "requirement" / "需求分析汇总.md").exists()


def test_unmatched_claims_fall_back_to_general_asset(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-TEST"
    _write_fixture(req_dir)
    (req_dir / "source" / "prd" / "写在前面.facts.yaml").write_text(
        yaml.safe_dump(
            {
                "claims": [
                    {
                        "id": "C-900",
                        "text": "本文档用于对齐三方排期与评审节奏",
                        "classification": "fact",
                        "evidence": [
                            {
                                "type": "text",
                                "page": "写在前面",
                                "source": "source/prd/写在前面.normalized.md",
                                "quote": "本文档用于对齐三方排期与评审节奏",
                                "confidence": 1.0,
                            }
                        ],
                        "conflicts_with": [],
                    }
                ]
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )

    result = build_semantic_assets(req_dir)
    general = next(
        (asset for asset in result["assets"] if asset["id"] == "asset-req-general"), None
    )

    assert general is not None
    assert [claim["id"] for claim in general["claims"]] == ["C-900"]
    assert general["analysisStatus"] == "draft"
```

保留该文件中第二个测试 `test_ui_inventory_classifies_controls_and_preserves_evidence` 不变（UI 分类逻辑不受本次改动影响）。

用以下内容整体替换 `tests/integration/test_semantic_assets_fidelity.py` 的断言部分（fixture 部分不变，从 `result = build_semantic_assets(req_dir)` 起替换）：

```python
    result = build_semantic_assets(req_dir)
    req_assets = [asset for asset in result["assets"] if asset["type"] == "requirement"]
    lifecycle = next(asset for asset in req_assets if "履约" in asset["title"])

    assert lifecycle["claims"]
    claim_texts = {claim["text"] for claim in lifecycle["claims"]}
    assert any("商家有责取消" in text for text in claim_texts)
    assert any("未按时送达" in text for text in claim_texts)
    assert lifecycle["acceptance"] == []
    assert lifecycle["scenarios"] == []
    assert lifecycle["analysisStatus"] == "draft"
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_semantic_analysis.py tests/integration/test_semantic_assets_fidelity.py
```

预期：失败于 `assert lifecycle["acceptance"] == []`（当前 acceptance 为 claim 原文）

- [ ] **Step 3: 重写 semantic_assets 的资产生成**

在 `app/prd_analysis/semantic_assets.py` 中：

（a）删除函数：`_acceptance_from_claims`、`_scenarios_from_claims`、`_scenario_type`、`_analysis_from_claims`、`_open_questions_from_claims`、`_risk_for_topic`、`_summary_from_claims`、`_summary`。

（b）新增：

```python
_RISK_KEYS = (
    "businessImpact",
    "failureProbability",
    "changeSensitivity",
    "dataSensitivity",
)
_GENERAL_RISK = {
    "businessImpact": "medium",
    "failureProbability": "medium",
    "changeSensitivity": "medium",
    "dataSensitivity": "low",
}


def _base_risk(topic: str) -> dict[str, Any]:
    """只给风险四维初值；rationale 必须由 Agent 依据 claim 撰写。"""
    spec = TOPIC_SPECS.get(topic, {}).get("risk") or _GENERAL_RISK
    risk = {key: spec[key] for key in _RISK_KEYS}
    risk["rationale"] = []
    risk["score"] = sum(
        {"low": 1, "medium": 2, "high": 3}[risk[key]] for key in _RISK_KEYS
    )
    return risk


def _shell_asset(
    *, asset_id: str, title: str, req_id: str, page_names: list[str],
    claims: list[dict[str, Any]], source_path: str,
) -> dict[str, Any]:
    return {
        "id": asset_id,
        "type": "requirement",
        "requirementId": req_id,
        "title": title,
        "page": page_names[0] if page_names else "",
        "source": {"kind": "axure-yuque", "path": source_path, "pages": page_names},
        "claims": claims,
        "acceptance": [],
        "acceptanceRefs": [],
        "scenarios": [],
        "risk": _base_risk(asset_id),
        "openQuestions": [],
        "analysisStatus": "draft",
        "pendingAgent": [
            "acceptance",
            "scenarios",
            "risk.rationale",
            "openQuestions",
        ],
    }
```

（c）替换 `build_semantic_assets` 中 requirement 资产构造段（原第 118-149 行）为：

```python
    req_id = _req_id(root)
    for asset_id, page_names in groups:
        spec = TOPIC_SPECS[asset_id]
        claims = [
            claim for claim in all_claims
            if claim.get("page") in page_names
            and any(keyword in str(claim.get("text")) for keyword in spec["keywords"])
        ]
        claims = _dedupe_claims(claims)
        asset = _shell_asset(
            asset_id=asset_id,
            title=spec["title"],
            req_id=req_id,
            page_names=page_names,
            claims=claims,
            source_path="source/prd.normalized.md",
        )
        _write_asset(requirement_dir, asset)
        assets.append(asset)

    assigned = {
        str(claim.get("id"))
        for asset in assets
        for claim in asset.get("claims") or []
    }
    remaining = [
        claim for claim in all_claims if str(claim.get("id")) not in assigned
    ]
    if remaining:
        general = _shell_asset(
            asset_id="asset-req-general",
            title="未归类页面事实",
            req_id=req_id,
            page_names=sorted({str(claim.get("page") or "") for claim in remaining}),
            claims=_dedupe_claims(remaining),
            source_path="source/prd.normalized.md",
        )
        _write_asset(requirement_dir, general)
        assets.append(general)
```

（d）替换函数尾部（原第 197-214 行）的汇总生成与 manifest 段为：

```python
    manifest_path = root / "manifest.yaml"
    manifest = _load(manifest_path)
    manifest = manifest if isinstance(manifest, dict) else {}
    manifest["reqId"] = req_id
    manifest.setdefault("title", root.name)
    manifest["assets"] = {
        **(manifest.get("assets") if isinstance(manifest.get("assets"), dict) else {}),
        "requirement": [
            f"requirement/{_filename(asset['title'])}.yaml" for asset in assets
        ],
    }
    manifest["fidelity"] = {
        **(manifest.get("fidelity") if isinstance(manifest.get("fidelity"), dict) else {}),
        "analysisStatus": "draft",
    }
    manifest_path.write_text(
        yaml.safe_dump(manifest, allow_unicode=True, sort_keys=False), encoding="utf-8"
    )
    return {"assets": assets, "manifest": manifest_path}
```

（e）`_summary_from_claims` 删除后，`build_semantic_assets` 里不得再引用 `summary`。

- [ ] **Step 4: 跑测试确认通过**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_semantic_analysis.py tests/integration/test_semantic_assets_fidelity.py
```

预期：`3 passed`

- [ ] **Step 5: 提交**

```powershell
git add app/prd_analysis/semantic_assets.py tests/unit/test_semantic_analysis.py tests/integration/test_semantic_assets_fidelity.py
git commit -m "refactor: shrink semantic assets to evidence-backed shells"
```

---

### Task 4: service 接线证据包并暴露 draft 状态

**Files:**
- Modify: `app/workflow/service.py:20`、`:65-91`
- Test: `tests/integration/test_prd_service_input.py:36-75`（重写第二个测试）

- [ ] **Step 1: 改写测试断言**

把 `tests/integration/test_prd_service_input.py` 的 `test_prd_service_consumes_existing_axure_capture` 从 `assert result.status == "awaiting_review"` 之后整体替换为：

```python
    assert result.status == "awaiting_review"
    assert list((req_dir / "requirement").glob("*.yaml"))

    draft_dir = req_dir / "requirement" / ".draft"
    assert (draft_dir / "evidence.json").is_file()
    draft = (draft_dir / "需求分析汇总.draft.md").read_text(encoding="utf-8")
    assert "DRAFT" in draft
    assert "异常场景处理" in draft
    assert not (req_dir / "requirement" / "需求分析汇总.md").exists()

    manifest = yaml.safe_load((req_dir / "manifest.yaml").read_text(encoding="utf-8"))
    assert manifest["fidelity"]["analysisStatus"] == "draft"

    asset = yaml.safe_load(next((req_dir / "requirement").glob("*.yaml")).read_text(encoding="utf-8"))
    assert asset["analysisStatus"] == "draft"
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/integration/test_prd_service_input.py
```

预期：`AssertionError`（`.draft/evidence.json` 不存在）；原 `next(glob("*.md"))` 也会 `StopIteration`

- [ ] **Step 3: 接线**

在 `app/workflow/service.py` 顶部导入区（`from app.prd_analysis.semantic_assets import build_semantic_assets` 之后）加：

```python
from app.prd_analysis.evidence_pack import build_evidence_pack
```

把 `run_prd_analysis` 中 `if not source_path and (requirement_dir / "source" / "prd.pages.yaml").is_file():` 分支体替换为：

```python
            generated = build_semantic_assets(requirement_dir)
            build_evidence_pack(requirement_dir)
            generated_paths = [
                str(path.relative_to(requirement_dir)).replace("\\", "/")
                for path in (requirement_dir / "requirement").glob("*.yaml")
            ]
            draft_dir = requirement_dir / "requirement" / ".draft"
            generated_paths.extend(
                str(path.relative_to(requirement_dir)).replace("\\", "/")
                for path in sorted(draft_dir.glob("*"))
                if path.is_file()
            )
            first_asset = next(
                (path for path in (requirement_dir / "requirement").glob("*.yaml")), None
            )
            if first_asset is None:
                raise ValueError("semantic asset generation produced no requirement asset")
            first_payload = yaml.safe_load(first_asset.read_text(encoding="utf-8")) or {}
            tool_run = ToolRunStore(requirement_dir).create(
                tool="prd-analysis",
                invocation_mode="standalone",
                status="awaiting_review",
                inputs=request.inputs,
                outputs=generated_paths,
            )
            return ToolAssetResult(
                str(first_payload.get("id") or first_asset.stem),
                first_asset,
                tool_run,
                "awaiting_review",
                "DRAFT evidence pack generated; write requirement/需求分析汇总.md "
                "and set analysisStatus=agent_authored before validating",
            )
```

`generated` 变量不再需要：把这一行写成裸调用 `build_semantic_assets(requirement_dir)`，避免未使用变量。

- [ ] **Step 4: 跑测试确认通过**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/integration/test_prd_service_input.py
```

预期：`2 passed`

- [ ] **Step 5: 提交**

```powershell
git add app/workflow/service.py tests/integration/test_prd_service_input.py
git commit -m "feat: hand evidence pack and DRAFT state to the authoring agent"
```

---

### Task 5: 门禁配置与 legacy 模式识别

**Files:**
- Modify: `app/prd_analysis/prd_gate.py:15-35`（常量）、`:46-60`（签名）、`:323-382`（collect 与入口）
- Modify: `config.example.yaml`、`config.yaml`
- Test: `tests/unit/test_prd_gate_authoring.py`（新建）

- [ ] **Step 1: 写失败测试**

创建 `tests/unit/test_prd_gate_authoring.py`（本任务只放前两个测试，后续任务继续追加）：

```python
from pathlib import Path

from app.prd_analysis.prd_gate import (
    GATE_DEFAULTS,
    collect_requirement_inputs,
    evaluate_requirement_dir,
    load_gate_config,
)


def _write_requirement(req_dir: Path, *, status: str | None) -> None:
    source = req_dir / "source" / "prd"
    source.mkdir(parents=True)
    (req_dir / "source" / "prd.pages.yaml").write_text(
        "pages:\n  - page: A.html\n    title: A页\n    images: []\n",
        encoding="utf-8",
    )
    (source / "A页.normalized.md").write_text("商家有责取消先进入履约中", encoding="utf-8")
    (source / "A页.facts.yaml").write_text(
        "claims:\n"
        "  - id: C-001\n"
        "    text: 商家有责取消先进入履约中\n"
        "    classification: fact\n"
        "    evidence:\n"
        "      - type: text\n"
        "        page: A页\n"
        "        source: source/prd/A页.normalized.md\n"
        "        quote: 商家有责取消先进入履约中\n"
        "        confidence: 1.0\n"
        "    conflicts_with: []\n",
        encoding="utf-8",
    )
    status_line = f"analysisStatus: {status}\n" if status else ""
    (req_dir / "requirement").mkdir(parents=True)
    (req_dir / "requirement" / "asset-req-a.yaml").write_text(
        "id: asset-req-a\n"
        "type: requirement\n"
        "requirementId: REQ-T\n"
        "title: 履约状态\n"
        "page: A页\n"
        "source:\n"
        "  kind: axure-yuque\n"
        "  path: source/prd.normalized.md\n"
        "  pages:\n"
        "    - A页\n"
        "claims:\n"
        "  - id: C-001\n"
        "    text: 商家有责取消先进入履约中\n"
        "    classification: fact\n"
        "    evidence:\n"
        "      - type: text\n"
        "        page: A页\n"
        "        source: source/prd/A页.normalized.md\n"
        "        quote: 商家有责取消先进入履约中\n"
        "        confidence: 1.0\n"
        "    conflicts_with: []\n"
        "acceptance: []\n"
        f"{status_line}",
        encoding="utf-8",
    )
    (req_dir / "manifest.yaml").write_text("reqId: REQ-T\nassets: {}\n", encoding="utf-8")


def test_gate_config_falls_back_to_defaults(tmp_path: Path) -> None:
    config = load_gate_config(tmp_path)

    assert config["anchoringThreshold"] == GATE_DEFAULTS["anchoringThreshold"]
    assert config["minOpenQuestions"] == GATE_DEFAULTS["minOpenQuestions"]


def test_gate_config_reads_quality_gate_section(tmp_path: Path) -> None:
    (tmp_path / "config.yaml").write_text(
        "qualityGate:\n  anchoringThreshold: 0.5\n  minOpenQuestions: 5\n",
        encoding="utf-8",
    )

    config = load_gate_config(tmp_path)

    assert config["anchoringThreshold"] == 0.5
    assert config["minOpenQuestions"] == 5


def test_authoring_mode_detected_from_analysis_status(tmp_path: Path) -> None:
    agent_dir = tmp_path / "REQ-AGENT"
    _write_requirement(agent_dir, status="agent_authored")
    legacy_dir = tmp_path / "REQ-LEGACY"
    _write_requirement(legacy_dir, status=None)

    assert collect_requirement_inputs(agent_dir)["authoring_mode"] == "agent"
    assert collect_requirement_inputs(legacy_dir)["authoring_mode"] == "legacy"
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_prd_gate_authoring.py
```

预期：`ImportError: cannot import name 'GATE_DEFAULTS'`

- [ ] **Step 3: 实现配置与模式识别**

在 `app/prd_analysis/prd_gate.py` 常量区（`_BRANCH_RE` 之后）加：

```python
GATE_DEFAULTS: dict[str, Any] = {
    "anchoringThreshold": 0.8,
    "minOpenQuestions": 3,
    "claimIdPattern": r"^C-\d{3,}$",
}
AUTHORING_MODES = ("agent", "legacy")


def load_gate_config(root: Path | None = None) -> dict[str, Any]:
    """读 ``config.yaml`` 的 ``qualityGate`` 段；缺失或损坏时返回默认值。"""
    config = dict(GATE_DEFAULTS)
    base = Path(root) if root is not None else _MODULE_DIR.parents[1]
    path = base / "config.yaml"
    if not path.is_file():
        return config
    try:
        payload = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    except (OSError, yaml.YAMLError):
        return config
    section = payload.get("qualityGate") if isinstance(payload, dict) else None
    if isinstance(section, dict):
        for key, value in section.items():
            if key in config and value is not None:
                config[key] = value
    return config
```

`_MODULE_DIR` 是 `app/prd_analysis`，`parents[1]` 是仓库根，与 `ROOT`/`config.yaml` 一致。

把 `evaluate_quality` 签名改为：

```python
def evaluate_quality(
    *,
    pages: Iterable[str],
    mapped_pages: Iterable[str],
    assets: Iterable[dict[str, Any]],
    summary_text: str,
    claims: Iterable[dict[str, Any]],
    gate_config: dict[str, Any] | None = None,
    authoring_mode: str = "legacy",
) -> dict[str, Any]:
```

函数体开头（`page_set = ...` 之前）加：

```python
    config = {**GATE_DEFAULTS, **(gate_config or {})}
    mode = authoring_mode if authoring_mode in AUTHORING_MODES else "legacy"
```

把 `collect_requirement_inputs` 里 `assets.append({...})` 换成扩展版本：

```python
        assets.append({
            "id": asset_id,
            "type": str(payload.get("type") or ""),
            "claims": [str(item.get("id")) for item in asset_claims],
            "sourceRefs": _asset_source_refs(payload),
            "factItems": _asset_fact_items(payload),
            "hasFactDeclarations": bool(payload.get("acceptance") or payload.get("fields")),
            "fieldsCount": len(payload.get("fields") or []),
            "elementsCount": len(payload.get("elements") or []),
            "analysisStatus": str(payload.get("analysisStatus") or ""),
            "acceptance": [str(item) for item in payload.get("acceptance") or [] if isinstance(item, str)],
            "acceptanceRefs": [
                [str(ref) for ref in refs]
                for refs in payload.get("acceptanceRefs") or []
                if isinstance(refs, list)
            ],
            "scenarios": [item for item in payload.get("scenarios") or [] if isinstance(item, dict)],
            "openQuestions": [str(item) for item in payload.get("openQuestions") or []],
            "riskRationale": [
                str(item)
                for item in ((payload.get("risk") or {}).get("rationale") or [])
            ],
        })
```

在 `collect_requirement_inputs` 的 `return` 前计算模式：

```python
    authoring_mode = "agent" if any(item.get("analysisStatus") for item in assets) else "legacy"
```

并在返回字典中加入 `"authoring_mode": authoring_mode`。

`evaluate_requirement_dir` 改为：

```python
def evaluate_requirement_dir(req_dir: Path | str) -> dict[str, Any]:
    """Run the quality gate against a real requirement directory."""
    root = Path(req_dir)
    inputs = collect_requirement_inputs(root)
    return evaluate_quality(
        pages=inputs["pages"],
        mapped_pages=inputs["mapped_pages"],
        assets=inputs["assets"],
        summary_text=inputs["summary_text"],
        claims=inputs["claims"],
        gate_config=load_gate_config(),
        authoring_mode=inputs["authoring_mode"],
    )
```

在 `config.example.yaml` 末尾追加：

```yaml
qualityGate:
  anchoringThreshold: 0.8
  minOpenQuestions: 3
  claimIdPattern: '^C-\d{3,}$'
```

`config.yaml`（本机文件，若存在）追加同名段，值保持一致。

- [ ] **Step 4: 跑测试确认通过**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_prd_gate_authoring.py
```

预期：`3 passed`

- [ ] **Step 5: 提交**

```powershell
git add app/prd_analysis/prd_gate.py config.example.yaml tests/unit/test_prd_gate_authoring.py
git commit -m "feat: add quality gate config and authoring mode detection"
```

---

### Task 6: 阻断项 draft_residue 与 acceptance_empty

**Files:**
- Modify: `app/prd_analysis/prd_gate.py`
- Test: `tests/unit/test_prd_gate_authoring.py`（追加）

- [ ] **Step 1: 追加失败测试**

在 `tests/unit/test_prd_gate_authoring.py` 追加：

```python
def test_draft_status_blocks_delivery(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-DRAFT"
    _write_requirement(req_dir, status="draft")
    (req_dir / "requirement" / "需求分析汇总.md").write_text(
        "# 需求分析汇总\n## 需求背景\n已完成\n", encoding="utf-8"
    )

    result = evaluate_requirement_dir(req_dir)

    kinds = {issue["kind"] for issue in result["issues"]}
    assert "draft_residue" in kinds
    assert result["status"] == "blocked"


def test_missing_final_report_blocks_delivery(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-NOFINAL"
    _write_requirement(req_dir, status="agent_authored")

    result = evaluate_requirement_dir(req_dir)

    kinds = {issue["kind"] for issue in result["issues"]}
    assert "draft_residue" in kinds


def test_draft_marker_inside_final_report_blocks_delivery(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-MARKER"
    _write_requirement(req_dir, status="agent_authored")
    (req_dir / "requirement" / "需求分析汇总.md").write_text(
        "# 需求分析汇总\n## 需求背景\nTODO: 待补\n", encoding="utf-8"
    )

    result = evaluate_requirement_dir(req_dir)

    kinds = {issue["kind"] for issue in result["issues"]}
    assert "draft_residue" in kinds


def test_empty_acceptance_blocks_delivery(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-EMPTY"
    _write_requirement(req_dir, status="agent_authored")
    (req_dir / "requirement" / "需求分析汇总.md").write_text(
        "# 需求分析汇总\n## 需求背景\n已完成\n", encoding="utf-8"
    )

    result = evaluate_requirement_dir(req_dir)

    kinds = {issue["kind"] for issue in result["issues"]}
    assert "acceptance_empty" in kinds
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_prd_gate_authoring.py
```

预期：新增 4 个测试失败于 `assert "draft_residue" in kinds`

- [ ] **Step 3: 实现两个阻断项**

在 `prd_gate.py` 中 `evaluate_quality` 之前加入：

```python
DRAFT_MARKERS = ("DRAFT", "TODO", "待 Agent", "待Agent")


def _requirement_assets(asset_list: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [item for item in asset_list if item.get("type") == "requirement"] or asset_list


def _draft_residue_issue(
    requirement_assets: list[dict[str, Any]], summary_text: str
) -> dict[str, Any] | None:
    items = [
        str(asset.get("id"))
        for asset in requirement_assets
        if str(asset.get("analysisStatus") or "") == "draft"
    ]
    if not summary_text.strip():
        items.append("requirement/需求分析汇总.md 缺失")
    else:
        markers = [marker for marker in DRAFT_MARKERS if marker in summary_text]
        if markers:
            items.append("终稿仍含草稿标记：" + "、".join(markers))
    if not items:
        return None
    return {
        "kind": "draft_residue",
        "severity": "blocking",
        "message": "工具① 未完成：资产仍为 draft，或终稿缺失/含草稿标记",
        "items": items,
    }


def _acceptance_empty_issue(
    requirement_assets: list[dict[str, Any]]
) -> dict[str, Any] | None:
    items = [
        str(asset.get("id"))
        for asset in requirement_assets
        if not (asset.get("acceptance") or [])
    ]
    if not items:
        return None
    return {
        "kind": "acceptance_empty",
        "severity": "blocking",
        "message": "requirement 资产缺少验收标准（acceptance 为空）",
        "items": items,
    }
```

在 `evaluate_quality` 中 `if missing_summary:` 块之后、`if advisory_unsourced:` 之前插入：

```python
    authoring_issues: list[dict[str, Any]] = []
    authoring_metrics: dict[str, Any] = {}
    if mode == "agent":
        req_assets = _requirement_assets(asset_list)
        for finder in (
            lambda: _draft_residue_issue(req_assets, summary_text),
            lambda: _acceptance_empty_issue(req_assets),
        ):
            found = finder()
            if found:
                authoring_issues.append(found)
        issues.extend(authoring_issues)
```

- [ ] **Step 4: 跑测试确认通过**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_prd_gate_authoring.py
```

预期：`7 passed`

- [ ] **Step 5: 提交**

```powershell
git add app/prd_analysis/prd_gate.py tests/unit/test_prd_gate_authoring.py
git commit -m "feat: block delivery on draft residue and empty acceptance"
```

---

### Task 7: 阻断项 anchoring_coverage、unknown_claim_ref、anchor_arity

**Files:**
- Modify: `app/prd_analysis/prd_gate.py`
- Test: `tests/unit/test_prd_gate_authoring.py`（追加）

- [ ] **Step 1: 追加失败测试**

```python
_ANCHORED_REPORT = """# 需求分析汇总

## 需求背景

商家有责取消后先进入履约中（证据：C-001）。

## 核心功能

- 展示履约中状态（证据：C-001）

## 交互流程

- 商家有责取消后先进入履约中，再进入已完结（证据：C-001）

## 数据设计

- 赔偿比例为 30%（证据：C-001）

## 异常场景处理

- 未按时送达时必须进入履约中（证据：C-001）

## 验收标准

- 商家有责取消时，锁单必须先进入履约中（证据：C-001）

## 技术风险与降级

- 异步状态窗口需避免重复触发（证据：C-001）

## 待确认项

- 申诉期时长待确认（证据：C-001）

## 页面与资产

- `asset-req-a`

## 证据边界

- 事实来自归一化文本
"""


def _fill_asset(req_dir: Path) -> None:
    (req_dir / "requirement" / "asset-req-a.yaml").write_text(
        "id: asset-req-a\n"
        "type: requirement\n"
        "requirementId: REQ-T\n"
        "title: 履约状态\n"
        "page: A页\n"
        "source:\n"
        "  kind: axure-yuque\n"
        "  path: source/prd.normalized.md\n"
        "  pages:\n"
        "    - A页\n"
        "claims:\n"
        "  - id: C-001\n"
        "    text: 商家有责取消先进入履约中\n"
        "    classification: fact\n"
        "    evidence:\n"
        "      - type: text\n"
        "        page: A页\n"
        "        source: source/prd/A页.normalized.md\n"
        "        quote: 商家有责取消先进入履约中\n"
        "        confidence: 1.0\n"
        "    conflicts_with: []\n"
        "acceptance:\n"
        "  - 商家有责取消时，锁单必须先进入履约中\n"
        "acceptanceRefs:\n"
        "  - [C-001]\n"
        "scenarios:\n"
        "  - type: functional\n"
        "    description: 商家有责取消后必须进入履约中\n"
        "  - type: negative\n"
        "    description: 用户有责取消时不得进入履约中\n"
        "  - type: boundary\n"
        "    description: 未按时送达且超过申诉期时必须进入履约中\n"
        "  - type: degradation\n"
        "    description: 申诉处理中超时需保持履约中并提示用户\n"
        "openQuestions:\n"
        "  - 申诉期时长待确认\n"
        "  - 打款失败重试规则待确认\n"
        "  - 责任判定字段待确认\n"
        "risk:\n"
        "  businessImpact: high\n"
        "  rationale:\n"
        "    - 状态流转影响用户权益\n"
        "analysisStatus: agent_authored\n",
        encoding="utf-8",
    )


def test_fully_anchored_report_passes(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-OK"
    _write_requirement(req_dir, status="agent_authored")
    _fill_asset(req_dir)
    (req_dir / "requirement" / "需求分析汇总.md").write_text(
        _ANCHORED_REPORT, encoding="utf-8"
    )

    result = evaluate_requirement_dir(req_dir)

    blocking = {issue["kind"] for issue in result["issues"]}
    assert blocking == set()
    assert result["status"] == "ready"
    assert result["metrics"]["anchoringCoverage"] == 1.0


def test_unanchored_report_blocks_delivery(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-NOANCHOR"
    _write_requirement(req_dir, status="agent_authored")
    _fill_asset(req_dir)
    (req_dir / "requirement" / "需求分析汇总.md").write_text(
        _ANCHORED_REPORT.replace("（证据：C-001）", ""), encoding="utf-8"
    )

    result = evaluate_requirement_dir(req_dir)

    kinds = {issue["kind"] for issue in result["issues"]}
    assert "anchoring_coverage" in kinds


def test_unknown_claim_reference_blocks_delivery(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-UNKNOWN"
    _write_requirement(req_dir, status="agent_authored")
    _fill_asset(req_dir)
    (req_dir / "requirement" / "需求分析汇总.md").write_text(
        _ANCHORED_REPORT.replace("C-001", "C-999"), encoding="utf-8"
    )

    result = evaluate_requirement_dir(req_dir)

    kinds = {issue["kind"] for issue in result["issues"]}
    assert "unknown_claim_ref" in kinds


def test_acceptance_refs_arity_mismatch_blocks_delivery(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-ARITY"
    _write_requirement(req_dir, status="agent_authored")
    _fill_asset(req_dir)
    path = req_dir / "requirement" / "asset-req-a.yaml"
    path.write_text(
        path.read_text(encoding="utf-8").replace(
            "acceptanceRefs:\n  - [C-001]\n",
            "acceptanceRefs:\n  - [C-001]\n  - [C-001]\n",
        ),
        encoding="utf-8",
    )
    (req_dir / "requirement" / "需求分析汇总.md").write_text(
        _ANCHORED_REPORT, encoding="utf-8"
    )

    result = evaluate_requirement_dir(req_dir)

    kinds = {issue["kind"] for issue in result["issues"]}
    assert "anchor_arity" in kinds
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_prd_gate_authoring.py
```

预期：`test_fully_anchored_report_passes` 通过但 `metrics["anchoringCoverage"]` 缺失；其余 3 个失败

- [ ] **Step 3: 实现锚定检查**

在 `prd_gate.py` 中加入：

```python
_FENCE = "```"


def _conclusion_lines(summary_text: str) -> list[str]:
    lines: list[str] = []
    in_fence = False
    for raw in summary_text.splitlines():
        line = raw.strip()
        if line.startswith(_FENCE):
            in_fence = not in_fence
            continue
        if in_fence or not line:
            continue
        if line.startswith("#"):
            continue
        if set(line) <= {"|", "-", ":", " "}:
            continue
        if line.startswith(("- ", "* ", "|")):
            lines.append(line)
    return lines


def _anchoring_checks(
    requirement_assets: list[dict[str, Any]],
    summary_text: str,
    claim_ids: set[str],
    config: dict[str, Any],
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    pattern = re.compile(str(config["claimIdPattern"]))
    lines = _conclusion_lines(summary_text)
    referenced: set[str] = set()
    anchored = 0
    for line in lines:
        found = {match.group(0) for match in pattern.finditer(line)}
        if found:
            anchored += 1
            referenced |= found
    total = len(lines)
    coverage = round(anchored / total, 4) if total else 1.0

    issues: list[dict[str, Any]] = []
    unknown = sorted(referenced - claim_ids)
    if unknown:
        issues.append({
            "kind": "unknown_claim_ref",
            "severity": "blocking",
            "message": "结论引用了不存在的 claim ID（疑似编造证据）",
            "items": unknown,
        })

    arity = [
        str(asset.get("id"))
        for asset in requirement_assets
        if (asset.get("acceptanceRefs") or [])
        and len(asset["acceptanceRefs"]) != len(asset.get("acceptance") or [])
    ]
    if arity:
        issues.append({
            "kind": "anchor_arity",
            "severity": "blocking",
            "message": "acceptanceRefs 与 acceptance 长度不一致，锚定无法按索引对齐",
            "items": arity,
        })

    if total and coverage < float(config["anchoringThreshold"]):
        issues.append({
            "kind": "anchoring_coverage",
            "severity": "blocking",
            "message": "终稿结论行缺少 claim 锚定",
            "items": [f"{anchored}/{total} 行带锚定（阈值 {config['anchoringThreshold']}）"],
        })

    metrics = {
        "anchoringCoverage": coverage,
        "conclusionLines": total,
        "anchoredLines": anchored,
    }
    return issues, metrics
```

在 `evaluate_quality` 的 agent 分支中，把它接进 `issues.extend(authoring_issues)` 之前：

```python
        claim_id_set = {str(item.get("id")) for item in claim_list if item.get("id")}
        anchoring_issues, anchoring_metrics = _anchoring_checks(
            req_assets, summary_text, claim_id_set, config
        )
        authoring_issues.extend(anchoring_issues)
        authoring_metrics.update(anchoring_metrics)
```

并把 `metrics` 字典改为先合并 `authoring_metrics`：

```python
    metrics = {
        "pageCoverage": _ratio(covered_pages, len(page_set)),
        "assetCount": len(asset_list),
        "claimCount": len(claim_list),
        "missingSourceRefCount": len(missing_evidence) + len(broken_item_evidence),
        "missingSummaryAssetCount": len(missing_summary),
        **authoring_metrics,
    }
```

- [ ] **Step 4: 跑测试确认通过**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_prd_gate_authoring.py
```

预期：`11 passed`

- [ ] **Step 5: 提交**

```powershell
git add app/prd_analysis/prd_gate.py tests/unit/test_prd_gate_authoring.py
git commit -m "feat: require claim anchoring and reject fabricated claim ids"
```

---

### Task 8: 阻断项 fragment_in_conclusion 与指纹校验

**Files:**
- Modify: `app/prd_analysis/prd_gate.py`
- Test: `tests/unit/test_prd_gate_authoring.py`（追加）

- [ ] **Step 1: 追加失败测试**

```python
import pytest


@pytest.mark.parametrize(
    "fragment",
    ["履约中", "【弹窗：锁单保障履约中 >】", "2026.09.04，锁单成功", "已完结"],
)
def test_fragment_acceptance_blocks_delivery(tmp_path: Path, fragment: str) -> None:
    req_dir = tmp_path / "REQ-FRAG"
    _write_requirement(req_dir, status="agent_authored")
    _fill_asset(req_dir)
    path = req_dir / "requirement" / "asset-req-a.yaml"
    path.write_text(
        path.read_text(encoding="utf-8").replace(
            "  - 商家有责取消时，锁单必须先进入履约中\n",
            f"  - {fragment}\n",
        ),
        encoding="utf-8",
    )
    (req_dir / "requirement" / "需求分析汇总.md").write_text(
        _ANCHORED_REPORT, encoding="utf-8"
    )

    result = evaluate_requirement_dir(req_dir)

    kinds = {issue["kind"] for issue in result["issues"]}
    assert "fragment_in_conclusion" in kinds


def test_copied_claim_text_as_acceptance_blocks_delivery(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-COPY"
    _write_requirement(req_dir, status="agent_authored")
    _fill_asset(req_dir)
    path = req_dir / "requirement" / "asset-req-a.yaml"
    path.write_text(
        path.read_text(encoding="utf-8").replace(
            "  - 商家有责取消时，锁单必须先进入履约中\n",
            "  - 商家有责取消先进入履约中\n",
        ),
        encoding="utf-8",
    )
    (req_dir / "requirement" / "需求分析汇总.md").write_text(
        _ANCHORED_REPORT, encoding="utf-8"
    )

    result = evaluate_requirement_dir(req_dir)

    kinds = {issue["kind"] for issue in result["issues"]}
    assert "fragment_in_conclusion" in kinds
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_prd_gate_authoring.py -k "fragment or copy"
```

预期：`4 failed, 1 failed`（`fragment_in_conclusion` 未实现）

- [ ] **Step 3: 实现碎片检测**

在 `prd_gate.py` 中加入：

```python
_ROLE_WORDS = (
    "应", "必须", "不得", "需", "展示", "进入",
    "生成", "触发", "校验", "返回", "禁止", "仅",
)
_DATE_PREFIX_RE = re.compile(r"^\d{4}\.\d{2}\.\d{2}")


def is_fragment_conclusion(text: str) -> bool:
    """判定一条结论是否为原文碎片（UI 标签/短词/示例日期/无判定词）。"""
    value = str(text or "").strip()
    if not value:
        return True
    if len(value) <= 6:
        return True
    if "【" in value or "》" in value:
        return True
    has_role = any(word in value for word in _ROLE_WORDS)
    if _DATE_PREFIX_RE.match(value) and not has_role:
        return True
    return not has_role


def _fragment_issue(
    requirement_assets: list[dict[str, Any]], claim_text_set: set[str]
) -> dict[str, Any] | None:
    items: list[str] = []
    for asset in requirement_assets:
        asset_id = str(asset.get("id"))
        for text in asset.get("acceptance") or []:
            if is_fragment_conclusion(text):
                items.append(f"{asset_id}/acceptance: {text}")
            elif text in claim_text_set:
                items.append(f"{asset_id}/acceptance: 原文搬运「{text}」")
        for scenario in asset.get("scenarios") or []:
            description = str(scenario.get("description") or "")
            if is_fragment_conclusion(description):
                items.append(f"{asset_id}/scenarios: {description}")
            elif description in claim_text_set:
                items.append(f"{asset_id}/scenarios: 原文搬运「{description}」")
    if not items:
        return None
    return {
        "kind": "fragment_in_conclusion",
        "severity": "blocking",
        "message": "结论层出现原文碎片或原文搬运，需改写为可判定断言",
        "items": items,
    }
```

在 agent 分支中，`authoring_issues.extend(anchoring_issues)` 之后加：

```python
        claim_text_set = {str(item.get("text")) for item in claim_list if item.get("text")}
        fragment = _fragment_issue(req_assets, claim_text_set)
        if fragment:
            authoring_issues.append(fragment)
```

- [ ] **Step 4: 跑测试确认通过**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_prd_gate_authoring.py
```

预期：`16 passed`

- [ ] **Step 5: 提交**

```powershell
git add app/prd_analysis/prd_gate.py tests/unit/test_prd_gate_authoring.py
git commit -m "feat: block fragment and copy-pasted conclusions in requirement assets"
```

---

### Task 9: 告警项与 legacy 降级

**Files:**
- Modify: `app/prd_analysis/prd_gate.py`
- Test: `tests/unit/test_prd_gate_authoring.py`（追加）+ `tests/integration/test_legacy_baseline_gate.py`（新建）

- [ ] **Step 1: 追加失败测试**

在 `tests/unit/test_prd_gate_authoring.py` 追加：

```python
def test_thin_open_questions_is_advisory(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-THIN"
    _write_requirement(req_dir, status="agent_authored")
    _fill_asset(req_dir)
    path = req_dir / "requirement" / "asset-req-a.yaml"
    path.write_text(
        path.read_text(encoding="utf-8")
        .replace("  - 打款失败重试规则待确认\n", "")
        .replace("  - 责任判定字段待确认\n", ""),
        encoding="utf-8",
    )
    (req_dir / "requirement" / "需求分析汇总.md").write_text(
        _ANCHORED_REPORT, encoding="utf-8"
    )

    result = evaluate_requirement_dir(req_dir)

    kinds = {item["kind"] for item in result["advisories"]}
    assert "open_questions_thin" in kinds
    assert result["status"] == "ready"


def test_scenario_duplicating_acceptance_is_advisory(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-DUP"
    _write_requirement(req_dir, status="agent_authored")
    _fill_asset(req_dir)
    path = req_dir / "requirement" / "asset-req-a.yaml"
    path.write_text(
        path.read_text(encoding="utf-8").replace(
            "    description: 商家有责取消后必须进入履约中\n",
            "    description: 商家有责取消时，锁单必须先进入履约中\n",
        ),
        encoding="utf-8",
    )
    (req_dir / "requirement" / "需求分析汇总.md").write_text(
        _ANCHORED_REPORT, encoding="utf-8"
    )

    result = evaluate_requirement_dir(req_dir)

    kinds = {item["kind"] for item in result["advisories"]}
    assert "scenario_balance" in kinds
```

创建 `tests/integration/test_legacy_baseline_gate.py`：

```python
from pathlib import Path

import pytest

from app.prd_analysis.prd_gate import evaluate_requirement_dir


LEGACY_DIR = (
    Path(__file__).resolve().parents[2]
    / "requirements"
    / "REQ-20261110-lock_order_test"
)


@pytest.mark.skipif(not LEGACY_DIR.is_dir(), reason="存量基线目录不存在")
def test_legacy_baseline_downgrades_authoring_checks_to_advisory() -> None:
    result = evaluate_requirement_dir(LEGACY_DIR)

    blocking = {issue["kind"] for issue in result["issues"]}
    advisory = {item["kind"] for item in result["advisories"]}

    assert "fragment_in_conclusion" not in blocking
    assert "fragment_in_conclusion" in advisory
    assert all(item["severity"] == "advisory" for item in result["advisories"])
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_prd_gate_authoring.py tests/integration/test_legacy_baseline_gate.py
```

预期：`open_questions_thin` / `scenario_balance` / legacy 降级均失败

- [ ] **Step 3: 实现告警与降级**

在 `prd_gate.py` 中加入：

```python
_SCENARIO_TYPES = ("functional", "negative", "boundary", "degradation")


def _authoring_advisories(
    requirement_assets: list[dict[str, Any]], config: dict[str, Any]
) -> list[dict[str, Any]]:
    advisories: list[dict[str, Any]] = []

    thin = [
        str(asset.get("id"))
        for asset in requirement_assets
        if len(asset.get("openQuestions") or []) < int(config["minOpenQuestions"])
    ]
    if thin:
        advisories.append({
            "kind": "open_questions_thin",
            "severity": "advisory",
            "message": f"待确认项少于 {config['minOpenQuestions']} 条，可能漏审未写清的规则",
            "items": thin,
        })

    unbalanced: list[str] = []
    for asset in requirement_assets:
        asset_id = str(asset.get("id"))
        scenarios = [item for item in asset.get("scenarios") or [] if isinstance(item, dict)]
        declared = {str(item.get("type") or "") for item in scenarios}
        missing = [name for name in _SCENARIO_TYPES if name not in declared]
        if missing:
            unbalanced.append(f"{asset_id}: 缺少场景类型 {', '.join(missing)}")
        acceptance = {str(item) for item in asset.get("acceptance") or []}
        duplicated = [
            str(item.get("description"))
            for item in scenarios
            if str(item.get("description") or "") in acceptance
        ]
        if duplicated:
            unbalanced.append(f"{asset_id}: 场景与验收标准完全重复 {len(duplicated)} 条")
    if unbalanced:
        advisories.append({
            "kind": "scenario_balance",
            "severity": "advisory",
            "message": "场景矩阵覆盖不足或缺少归纳（仅搬运验收标准）",
            "items": unbalanced,
        })

    return advisories
```

把 agent 分支改为"先统一收集、再按模式路由"，避免两套重复代码。用下面整段替换 Task 6/7/8 逐步拼出来的 `authoring_issues` 收集块（从 `authoring_issues: list[dict[str, Any]] = []` 到 `issues.extend(authoring_issues)`）：

```python
    authoring_issues: list[dict[str, Any]] = []
    authoring_metrics: dict[str, Any] = {}
    req_assets = _requirement_assets(asset_list)
    if req_assets:
        for finder in (
            lambda: _draft_residue_issue(req_assets, summary_text),
            lambda: _acceptance_empty_issue(req_assets),
        ):
            found = finder()
            if found:
                authoring_issues.append(found)
        claim_id_set = {str(item.get("id")) for item in claim_list if item.get("id")}
        anchoring_issues, authoring_metrics = _anchoring_checks(
            req_assets, summary_text, claim_id_set, config
        )
        authoring_issues.extend(anchoring_issues)
        claim_text_set = {str(item.get("text")) for item in claim_list if item.get("text")}
        fragment = _fragment_issue(req_assets, claim_text_set)
        if fragment:
            authoring_issues.append(fragment)

        advisories.extend(_authoring_advisories(req_assets, config))
        if mode == "agent":
            issues.extend(authoring_issues)
        else:
            # 存量目录：同样审查，但不阻断交付（规格 §5.4）。
            advisories.extend(
                {**issue, "severity": "advisory"} for issue in authoring_issues
            )
```

替换后，Task 6 的 `if mode == "agent":` 简化块与 Task 7/8 的追加片段必须**整体消失**，只保留上面这一份。

- [ ] **Step 4: 跑测试确认通过**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/unit/test_prd_gate_authoring.py tests/integration/test_legacy_baseline_gate.py
```

预期：`18 passed, 1 skipped`（若存量目录缺失则跳过）

- [ ] **Step 5: 提交**

```powershell
git add app/prd_analysis/prd_gate.py tests/unit/test_prd_gate_authoring.py tests/integration/test_legacy_baseline_gate.py
git commit -m "feat: add authoring advisories and downgrade legacy baselines"
```

---

### Task 10: 工具② 拒绝 draft 需求

**Files:**
- Modify: `app/workflow/service.py:177-183`（`run_testcase_generation` 开头）
- Test: `tests/integration/test_tool_2_4_services.py` 或新建 `tests/integration/test_draft_gating.py`

- [ ] **Step 1: 写失败测试**

创建 `tests/integration/test_draft_gating.py`：

```python
from pathlib import Path

import pytest

from app.workflow.service import ToolRequest, UnifiedWorkflowService


def _draft_requirement(root: Path) -> str:
    req_dir = root / "REQ-DRAFT"
    (req_dir / "requirement").mkdir(parents=True)
    (req_dir / "manifest.yaml").write_text(
        "reqId: REQ-DRAFT\nfidelity:\n  analysisStatus: draft\nassets: {}\n",
        encoding="utf-8",
    )
    return "REQ-DRAFT"


def test_testcase_generation_refuses_draft_requirement(tmp_path: Path) -> None:
    root = tmp_path / "requirements"
    req_id = _draft_requirement(root)
    service = UnifiedWorkflowService(root)

    with pytest.raises(ValueError, match="draft"):
        service.run_testcase_generation(
            ToolRequest(
                requirement_id=req_id,
                inputs={"requirementAsset": {"requirementId": req_id, "title": "T", "claims": []}},
            )
        )
```

- [ ] **Step 2: 跑测试确认失败**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/integration/test_draft_gating.py
```

预期：`Failed: DID NOT RAISE`

- [ ] **Step 3: 实现拒绝**

在 `app/workflow/service.py` 模块级（`class UnifiedWorkflowService` 之前）加：

```python
def _authoring_status(requirements_root: Path, requirement_id: str) -> str:
    manifest = Path(requirements_root) / requirement_id / "manifest.yaml"
    if not manifest.is_file():
        return ""
    payload = yaml.safe_load(manifest.read_text(encoding="utf-8")) or {}
    if not isinstance(payload, dict):
        return ""
    fidelity = payload.get("fidelity")
    fidelity = fidelity if isinstance(fidelity, dict) else {}
    return str(fidelity.get("analysisStatus") or "")
```

在 `run_testcase_generation` 第一行（`requirement_id = ...` 之后）加：

```python
        if _authoring_status(self.requirements_root, requirement_id) == "draft":
            raise ValueError(
                f"{requirement_id} 的需求分析仍为 draft：请先按 prd-analysis SKILL 完成 "
                "requirement/需求分析汇总.md，并把 analysisStatus 改为 agent_authored"
            )
```

- [ ] **Step 4: 跑测试确认通过**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/integration/test_draft_gating.py
```

预期：`1 passed`

- [ ] **Step 5: 提交**

```powershell
git add app/workflow/service.py tests/integration/test_draft_gating.py
git commit -m "feat: refuse testcase generation until requirement authoring completes"
```

---

### Task 11: 重写 SKILL.md、黄金样板与文档

**Files:**
- Modify: `agent/skills/prd-analysis/SKILL.md`（整体替换）
- Create: `agent/skills/prd-analysis/examples/`（复制旧项目样板）
- Modify: `README.md`（门禁命令）、`.gitignore`（`.draft/`）

- [ ] **Step 1: 复制黄金样板**

```powershell
New-Item -ItemType Directory -Force 'agent\skills\prd-analysis\examples' | Out-Null
Copy-Item 'D:\auto-test-agent-workflow\requirements\REQ-038-order-lock\requirement\REQ-038-锁单履约状态与赔偿-需求分析汇总.md' 'agent\skills\prd-analysis\examples\REQ-038-黄金样板.md'
```

若旧项目不可达，手工把那份汇总粘贴到该路径；文件缺失时 Step 5 的校验会失败。

- [ ] **Step 2: 整体替换 SKILL.md**

```markdown
# PRD Analysis Skill（工具①）

## 角色

你是资深产品设计顾问。目标不是复述 PRD，而是让开发看了不反复追问、测试看了能直接写用例。
审查重点是**PRD 没写什么**：异常、边界、降级、数据口径、待确认项。

## 输入

| 文件 | 用途 |
|---|---|
| `requirement/.draft/evidence.json` | **主输入**：claim 索引、页面、抓取元信息 |
| `source/prd/*.normalized.md` | 核对原文用；不要凭它重抽 claim |
| `requirement/.draft/需求分析汇总.draft.md` | 章节骨架与 claim ID 索引 |

`.draft/` 下的文件**不是交付物**，不要提交、不要改名。

## 工作步骤

1. 读 `evidence.json`，按 `pages` 与 `claims` 建立全局理解。
2. 打开每个 `requirement/asset-req-*.yaml`，确认 claim 归属是否符合业务主题；不符时在终稿中按业务重新组织，但**不要删除 claim**。
3. 在 `requirement/需求分析汇总.md` 写终稿（新建文件，替换 DRAFT 骨架），章节见下。
4. 填写资产内容字段：`acceptance`、`acceptanceRefs`、`scenarios`、`risk.rationale`、`openQuestions`。
5. 把每个资产的 `analysisStatus` 与 `manifest.yaml` 的 `fidelity.analysisStatus` 改为 `agent_authored`。
6. 跑门禁并修到绿：`python validate.py --req-dir requirements/<REQ>`。
7. 在工具级报告中说明未覆盖项与原因。

## 输出契约

终稿必写 8 章，缺信息写“待确认”，不许省略：

1. 需求背景　2. 核心功能　3. 交互流程　4. 数据设计
5. 异常场景处理　6. 验收标准　7. 技术风险与降级　8. 待确认项

另加 `## 页面与资产`（列出每个资产 ID）与 `## 证据边界`。

**锚定**：每条结论行末尾标注 `（证据：C-001, C-079）`；引用的 ID 必须真实存在于 `evidence.json`。
**验收标准**：写成可判定断言，例：`商家有责取消时，锁单必须先进入“履约中”，不能直接进入“已完结”`。
**资产锚定**：`acceptanceRefs` 与 `acceptance` 按索引一一对应，长度必须相等。

## 禁止事项

- 不编造业务规则；不确定的一律写“待确认”。
- 原型里的日期、金额、比例是**示例**，不得写成固定业务规则。
- UI 标签（如 `【弹窗：锁单保障履约中 >】`）不是业务结论，不得进入验收标准或场景。
- 不得把 claim 原文直接当验收标准（门禁会判定为原文搬运）。
- 画布外参考图（`offCanvasImages`）不作为事实来源。
- 禁止只写正常流程；异常、边界、降级是审查重点。

## 自查清单

- [ ] 8 章齐全，未省略
- [ ] 每条结论行都有 claim 锚定，且 ID 真实存在
- [ ] 每条 acceptance 可判定，且不是 claim 原文
- [ ] `acceptanceRefs` 与 `acceptance` 等长
- [ ] 场景覆盖正常/异常/边界/降级，且不是 acceptance 的复制
- [ ] 待确认项 ≥ 3 条
- [ ] 所有资产与 manifest 的 `analysisStatus` 已改为 `agent_authored`
- [ ] `python validate.py --req-dir` 返回 0

## 参考

`examples/REQ-038-黄金样板.md`：旧项目产出的合格报告，照此体裁与粒度写。
```

- [ ] **Step 3: 忽略草稿目录**

在 `.gitignore` 末尾追加：

```
# 工具① 的瞬态草稿（证据包与骨架，不交付）
requirements/**/.draft/
```

- [ ] **Step 4: README 记录门禁入口**

在 `README.md` 的验证/质量章节追加：

```markdown
### 工具① 交付门禁

```powershell
python validate.py --req-dir requirements/<REQ>
```

退出码 0 表示通过，1 表示存在阻断项。本地自查与 CI 使用同一条命令：
阻断项（draft 残留、验收标准为空、结论未锚定、引用不存在的 claim、结论碎片）会让 CI 变红；
告警项（章节缺失、场景覆盖不足、待确认项过少、溯源仅到资产级）不阻断。
```

- [ ] **Step 5: 校验样板与技能文件存在**

```powershell
Test-Path 'agent\skills\prd-analysis\SKILL.md'
Test-Path 'agent\skills\prd-analysis\examples\REQ-038-黄金样板.md'
Select-String -Path 'agent\skills\prd-analysis\SKILL.md' -Pattern 'acceptanceRefs' -Quiet
Select-String -Path 'agent\skills\prd-analysis\SKILL.md' -Pattern 'agent_authored' -Quiet
```

预期：四行全部为 `True`

- [ ] **Step 6: 提交**

```powershell
git add agent/skills/prd-analysis README.md .gitignore
git commit -m "docs: rewrite prd-analysis skill with authoring contract and golden sample"
```

---

### Task 12: 端到端门禁测试与全量验证

**Files:**
- Test: `tests/integration/test_prd_agent_handoff_flow.py`（新建）

- [ ] **Step 1: 写端到端测试**

创建 `tests/integration/test_prd_agent_handoff_flow.py`：

```python
"""接线级验证：代码产 DRAFT → Agent 填写 → 门禁放行。"""

from pathlib import Path

import yaml

from app.prd_analysis.evidence_pack import build_evidence_pack
from app.prd_analysis.prd_gate import evaluate_requirement_dir
from app.prd_analysis.semantic_assets import build_semantic_assets


FINAL_REPORT = """# 需求分析汇总

## 需求背景

商家有责取消或未按时送达后，用户需看到赔偿处理过程（证据：C-001）。

## 核心功能

- 锁单状态必须包含“履约中”与“已完结”（证据：C-001）

## 交互流程

- 商家有责取消后先进入履约中，申诉期结束后再进入已完结（证据：C-001）

## 数据设计

- 赔偿比例为 30%，示例金额 ¥0.30（证据：C-002）

## 异常场景处理

- 未按时送达时不得直接进入已完结，必须保持履约中（证据：C-001）

## 验收标准

- 商家有责取消时，锁单必须先进入“履约中”（证据：C-001）

## 技术风险与降级

- 申诉与打款存在异步窗口，需避免重复触发（证据：C-002）

## 待确认项

- 申诉期时长待确认（证据：C-001）

## 页面与资产

- `asset-req-fulfillment-status`

## 证据边界

- 事实来自归一化文本，画布外图片未采信
"""


def _fixture(req_dir: Path) -> None:
    source = req_dir / "source" / "prd"
    source.mkdir(parents=True)
    (req_dir / "source" / "prd.pages.yaml").write_text(
        yaml.safe_dump(
            {
                "reqId": "REQ-FLOW",
                "source": {"indexUrl": "https://example/index.html", "fetchedAt": "2026-11-10T11:17:01+08:00"},
                "pages": [{"page": "c端.html", "title": "c端", "images": [], "offCanvasImages": []}],
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )
    (source / "c端.normalized.md").write_text(
        "商家有责取消/未按时送达，先进入“履约中”状态\n赔偿金 = 首期租金 ¥1.00*30%=¥0.30\n",
        encoding="utf-8",
    )
    (req_dir / "manifest.yaml").write_text("reqId: REQ-FLOW\nassets: {}\n", encoding="utf-8")


def test_draft_is_blocked_then_agent_authoring_turns_gate_green(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-FLOW"
    _fixture(req_dir)

    build_semantic_assets(req_dir)
    pack = build_evidence_pack(req_dir)

    draft_result = evaluate_requirement_dir(req_dir)
    assert draft_result["status"] == "blocked"
    assert "draft_residue" in {issue["kind"] for issue in draft_result["issues"]}

    claim_ids = [claim["id"] for claim in pack["claims"]]
    assert "C-001" in claim_ids

    asset_path = req_dir / "requirement" / "履约中状态与锁单履约生命周期.yaml"
    asset = yaml.safe_load(asset_path.read_text(encoding="utf-8"))
    asset["acceptance"] = [
        "商家有责取消时，锁单必须先进入“履约中”，不能直接进入“已完结”",
        "未按时送达时，锁单必须保持“履约中”直至申诉期结束",
    ]
    asset["acceptanceRefs"] = [["C-001"], ["C-001"]]
    asset["scenarios"] = [
        {"type": "functional", "description": "商家有责取消后进入履约中并展示赔偿受理"},
        {"type": "negative", "description": "用户有责取消时不得进入履约中"},
        {"type": "boundary", "description": "申诉期结束时必须转为已完结"},
        {"type": "degradation", "description": "赔偿转账取消时必须展示异议核实结果"},
    ]
    asset["openQuestions"] = [
        "申诉期时长待确认",
        "打款失败重试规则待确认",
        "责任判定字段来源待确认",
    ]
    asset["risk"]["rationale"] = ["状态流转影响用户权益"]
    asset["analysisStatus"] = "agent_authored"
    asset_path.write_text(
        yaml.safe_dump(asset, allow_unicode=True, sort_keys=False), encoding="utf-8"
    )

    manifest_path = req_dir / "manifest.yaml"
    manifest = yaml.safe_load(manifest_path.read_text(encoding="utf-8"))
    manifest["fidelity"]["analysisStatus"] = "agent_authored"
    manifest_path.write_text(
        yaml.safe_dump(manifest, allow_unicode=True, sort_keys=False), encoding="utf-8"
    )
    (req_dir / "requirement" / "需求分析汇总.md").write_text(FINAL_REPORT, encoding="utf-8")

    final_result = evaluate_requirement_dir(req_dir)

    assert final_result["status"] == "ready", final_result["issues"]
    assert final_result["metrics"]["anchoringCoverage"] == 1.0
```

- [ ] **Step 2: 跑测试确认通过**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q tests/integration/test_prd_agent_handoff_flow.py
```

预期：`1 passed`。若 `ready` 断言失败，读 `final_result["issues"]` 的 `kind` 逐项修 fixture（不要放宽门禁）。

- [ ] **Step 3: 跑全量测试**

```powershell
$env:PYTHONIOENCODING='utf-8'; python -m pytest -q
```

预期：全绿。若 `tests/integration/test_prd_service_input.py` 或 `test_semantic_*` 失败，说明 Task 3/4 的断言未同步，回改测试。

- [ ] **Step 4: 对存量目录跑一次真实门禁，确认只告警**

```powershell
$env:PYTHONIOENCODING='utf-8'; python validate.py --req-dir requirements/REQ-20261110-lock_order_test --ascii
```

预期：输出含 `[WARN] [fragment_in_conclusion]` 与 `[WARN] [anchoring_coverage]`，不含对应 `[FAIL]`；进程不因这两项失败（其余既有阻断项按实际情况）。

- [ ] **Step 5: 真实 PRD 端到端（人工，一次）**

存量目录必须保持不动，所以先复制一份再跑：

```powershell
$src = 'requirements\REQ-20261110-lock_order_test'
$dst = 'requirements\REQ-20261111-lock_order_authored'
if (-not (Test-Path $dst)) { Copy-Item -Recurse $src $dst }
(Get-Content "$dst\manifest.yaml" -Raw) -replace 'REQ-20261110-lock_order_test', 'REQ-20261111-lock_order_authored' | Set-Content "$dst\manifest.yaml"
$env:PYTHONIOENCODING='utf-8'; python -m workflow analyze-prd --requirements-root requirements --requirement-id REQ-20261111-lock_order_authored --title '锁单履约状态与赔偿'
```

预期：`REQ-20261111-lock_order_authored/.draft/evidence.json` 与 DRAFT 骨架生成，新 ToolRun 产出，且 `requirement/需求分析汇总.md` **不存在**（等待 Agent 撰写）。

随后由 Agent 按 SKILL.md 撰写终稿、填写资产、把 `analysisStatus` 改为 `agent_authored`，再跑：

```powershell
$env:PYTHONIOENCODING='utf-8'; python validate.py --req-dir requirements/REQ-20261111-lock_order_authored --ascii
```

预期：退出码 0。人工按五维对比 `agent/skills/prd-analysis/examples/REQ-038-黄金样板.md`（章节完整、状态机、金额口径、异常边界、待确认项）。

- [ ] **Step 6: 提交**

```powershell
git add tests/integration/test_prd_agent_handoff_flow.py
git commit -m "test: cover draft-to-authored handoff through the quality gate"
```

---

## 验收对照

| 规格章节 | 落地任务 |
|---|---|
| §4.1 evidence.json | Task 2 |
| §4.2 DRAFT 骨架 | Task 2 |
| §4.3 资产外壳 / 状态推进 / 兜底主题 | Task 3、Task 4 |
| §4.4 锚定格式 | Task 7、Task 11 |
| §4.5 终稿章节 | Task 11、Task 12 |
| §5.1 五个阻断项 | Task 6、7、8 |
| §5.2 三个告警项 | Task 9 |
| §5.3 配置 | Task 5 |
| §5.4 legacy 降级 | Task 9 |
| §6 错误处理（工具②拒绝 draft） | Task 10 |
| §7 兼容性（存量不动） | Task 9（只读识别，不改文件） |
| §8 测试策略 | Task 2、5-10、12 |
| §9 验收标准 | Task 12 |
