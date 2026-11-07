from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml


class ManifestStore:
    """Read and write a manifest while preserving fields this version does not know."""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)

    def load(self) -> dict[str, Any]:
        if not self.path.is_file():
            return {}
        payload = yaml.safe_load(self.path.read_text(encoding="utf-8"))
        return payload if isinstance(payload, dict) else {}

    def save(self, payload: dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(
            yaml.safe_dump(payload, allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
