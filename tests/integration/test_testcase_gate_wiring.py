"""validate.py 必须把 testcase/ 纳入校验并跑用例门禁。"""

from pathlib import Path

import yaml

from validate import validate_requirement_dir_result


def _case() -> dict:
    return {
        "id": "asset-tc-req-001-001",
        "type": "testcase",
        "requirementId": "REQ-001",
        "requirementAssetId": "asset-req-a",
        "title": "履约中状态-验收01",
        "scenarioType": "negative",
        "priority": "P1",
        "expectedResult": "",
        "steps": [],
        "expected": [],
        "acceptanceIndex": 0,
        "acceptanceRefs": ["C-001"],
        "analysisStatus": "draft",
    }


def test_validate_req_dir_reports_testcase_gate(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-001"
    (req_dir / "requirement").mkdir(parents=True)
    (req_dir / "testcase").mkdir(parents=True)
    (req_dir / "requirement" / "asset-req-a.yaml").write_text(
        yaml.safe_dump(
            {
                "id": "asset-req-a",
                "type": "requirement",
                "requirementId": "REQ-001",
                "title": "履约中状态",
                "acceptance": ["商家有责取消时，锁单必须先进入「履约中」"],
                "acceptanceRefs": [["C-001"]],
                "claims": [{"id": "C-001", "text": "商家有责取消先进入履约中"}],
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )
    (req_dir / "testcase" / "case.yaml").write_text(
        yaml.safe_dump(_case(), allow_unicode=True, sort_keys=False), encoding="utf-8"
    )

    result = validate_requirement_dir_result(req_dir)

    kinds = {issue["kind"] for issue in result["testcaseGate"]["issues"]}
    assert "testcase_draft_residue" in kinds
    assert result["ok"] is False
    assert any("用例质量门禁" in line for line in result["lines"])
