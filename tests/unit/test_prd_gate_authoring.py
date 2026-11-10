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
