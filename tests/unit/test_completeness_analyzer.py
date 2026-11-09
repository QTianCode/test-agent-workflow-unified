from pathlib import Path
import subprocess

from app.completeness_review.analyzer import analyze_testcases


def _git(repo: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True)


def test_completeness_analyzer_maps_case_to_matching_code(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-b", "main")
    _git(repo, "config", "user.email", "test@example.com")
    _git(repo, "config", "user.name", "Test")
    (repo / "order_service.py").write_text(
        "def fulfillment_status(order):\n    return '履约中'\n",
        encoding="utf-8",
    )
    cases = [
        {
            "id": "asset-tc-001",
            "title": "履约中状态展示",
            "scenarioType": "functional",
            "sourceClaimIds": ["C-001"],
            "searchTerms": ["fulfillment_status", "履约中"],
        }
    ]

    result = analyze_testcases(repo, cases)

    assert result["findings"][0]["verdict"] == "pass"
    assert result["findings"][0]["codePath"]
    assert result["verification"] == "静态推断"


def test_completeness_analyzer_reports_uncovered_case(tmp_path: Path) -> None:
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-b", "main")

    result = analyze_testcases(
        repo,
        [{"id": "asset-tc-002", "title": "不存在的履约逻辑", "searchTerms": ["missing_symbol"]}],
    )

    assert result["findings"][0]["verdict"] == "not-covered"
    assert result["supplementalTestSuggestions"]
