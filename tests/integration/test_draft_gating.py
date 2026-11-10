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
                inputs={
                    "requirementAsset": {
                        "requirementId": req_id,
                        "title": "T",
                        "claims": [],
                    }
                },
            )
        )
