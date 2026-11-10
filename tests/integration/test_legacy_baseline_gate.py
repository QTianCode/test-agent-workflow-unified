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
