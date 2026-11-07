from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class Asset:
    """Canonical representation of a requirement-scoped business asset."""

    id: str
    type: str
    requirement_id: str
    title: str
    data: dict[str, Any] = field(default_factory=dict)
    legacy_id: str | None = None

    def to_dict(self) -> dict[str, Any]:
        payload = dict(self.data)
        payload["id"] = self.id
        payload["type"] = self.type
        payload["requirementId"] = self.requirement_id
        payload["title"] = self.title
        if self.legacy_id:
            payload["legacyId"] = self.legacy_id
        return payload
