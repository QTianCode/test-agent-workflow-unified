from pathlib import Path


ROOT = Path(__file__).parents[2]
EXCLUDED = {
    ROOT / "docs" / "migration",
    ROOT / "tests" / "migration",
}


def _is_excluded(path: Path) -> bool:
    return any(parent == excluded for excluded in EXCLUDED for parent in path.parents)


def test_runtime_sources_do_not_reference_external_source_checkouts() -> None:
    forbidden = (
        "D:/ui-auto-agent",
        "D:\\ui-auto-agent",
        "~/.workbuddy/skills/branch-diff-impact-review",
    )
    roots = (
        ROOT / "app",
        ROOT / "agent",
        ROOT / "config.example.yaml",
        ROOT / "install.ps1",
        ROOT / "install.sh",
    )
    files: list[Path] = []
    for root in roots:
        if root.is_file():
            files.append(root)
        elif root.is_dir():
            files.extend(path for path in root.rglob("*") if path.is_file())

    for path in files:
        if _is_excluded(path) or "node_modules" in path.parts or "dist" in path.parts:
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        assert not any(value in text for value in forbidden), path
