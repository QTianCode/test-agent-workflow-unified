from __future__ import annotations

from pathlib import Path


ASSET_DIRECTORIES = {
    "requirement": "requirement",
    "ui_inventory": "requirement",
    "testcase": "testcase",
    "code_review": "review",
    "completeness_review": "review",
    "review": "review",
    "case": "automation/cases",
    "coverage": "coverage",
}


class RequirementStore:
    """Resolve requirement-scoped paths without writing outside the root."""

    def __init__(self, root: str | Path) -> None:
        self.root = Path(root).resolve()

    def requirement_dir(self, requirement_id: str) -> Path:
        path = self.root / requirement_id
        self._assert_inside_root(path)
        return path

    def ensure_requirement(self, requirement_id: str) -> Path:
        requirement_dir = self.requirement_dir(requirement_id)
        for relative in (
            "source",
            "requirement",
            "testcase",
            "review",
            "automation/cases",
            "automation/execution",
            "coverage",
            "runs/tools",
            "runs/workflows",
        ):
            (requirement_dir / relative).mkdir(parents=True, exist_ok=True)
        return requirement_dir

    def asset_path(self, requirement_id: str, asset_type: str, filename: str) -> Path:
        relative_dir = ASSET_DIRECTORIES.get(asset_type)
        if relative_dir is None:
            raise ValueError(f"unsupported asset type: {asset_type}")
        path = self.requirement_dir(requirement_id) / relative_dir / filename
        self._assert_inside_root(path)
        return path

    def _assert_inside_root(self, path: Path) -> None:
        try:
            path.resolve().relative_to(self.root)
        except ValueError as exc:
            raise ValueError(f"path escapes requirements root: {path}") from exc
