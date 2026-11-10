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
