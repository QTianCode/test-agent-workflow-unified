from pathlib import Path
import subprocess

from app.code_review.analyzer import analyze_repository, collect_impact_evidence


def _git(repo: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), *args],
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    return result.stdout.strip()


def _fixture_repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-b", "main")
    _git(repo, "config", "user.email", "test@example.com")
    _git(repo, "config", "user.name", "Test")
    (repo / "order_service.py").write_text(
        "def submit_order(amount):\n    return amount\n",
        encoding="utf-8",
    )
    _git(repo, "add", ".")
    _git(repo, "commit", "-m", "initial")
    _git(repo, "switch", "-c", "feature/order-payment")
    (repo / "order_service.py").write_text(
        "def submit_order(amount):\n    payment_status = charge_payment(amount)\n    return payment_status\n",
        encoding="utf-8",
    )
    (repo / "config.yaml").write_text("payment_timeout: 3\n", encoding="utf-8")
    _git(repo, "add", ".")
    _git(repo, "commit", "-m", "add payment flow")
    return repo


def test_analyzer_returns_changes_symbols_risks_and_test_suggestions(tmp_path: Path) -> None:
    repo = _fixture_repo(tmp_path)

    result = analyze_repository(repo, base_branch="main", change_branch="feature/order-payment")

    assert result["verification"] == "静态推断"
    assert result["changes"]
    assert any("order_service.py" in item["files"] for item in result["changes"])
    assert any("submit_order" in symbol for symbol in result["symbols"])
    assert any(item["level"] == "high" for item in result["risks"])
    assert result["testSuggestions"]


def test_analyzer_reports_missing_branch_without_faking_diff(tmp_path: Path) -> None:
    repo = _fixture_repo(tmp_path)

    result = analyze_repository(repo, base_branch="main", change_branch="missing")

    assert result["changes"] == []
    assert result["verification"] == "静态推断"
    assert result["analysisWarnings"]


def test_impact_evidence_reports_hunks_and_changed_symbols(tmp_path: Path) -> None:
    repo = _fixture_repo(tmp_path)

    evidence = collect_impact_evidence(
        repo, base_branch="main", change_branch="feature/order-payment"
    )

    assert evidence["verification"] == "静态推断"
    files = {item["file"]: item for item in evidence["files"]}
    assert "order_service.py" in files and "config.yaml" in files

    service = files["order_service.py"]
    assert service["added"]
    assert service["removed"]
    assert any(
        symbol["symbol"] == "submit_order" for symbol in service["changedSymbols"]
    )
    assert "变更文件" in evidence["summary"]
