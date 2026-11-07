from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import yaml

from .manifest import ManifestStore
from .models import Asset


LEGACY_TYPES = {
    "TC": "testcase",
    "IMP": "code_review",
    "REV": "completeness_review",
    "COV": "coverage",
}

LEGACY_PATTERN = re.compile(r"^(TC|IMP|REV|COV)-([0-9]+)(?:-.+)?$", re.IGNORECASE)


class LegacyAssetReader:
    def read(self, path: str | Path) -> Asset:
        source = Path(path)
        payload = yaml.safe_load(source.read_text(encoding="utf-8"))
        if not isinstance(payload, dict):
            raise ValueError(f"legacy asset must be a mapping: {source}")

        legacy_id = str(payload.get("id") or "")
        match = LEGACY_PATTERN.match(legacy_id)
        if not match:
            raise ValueError(f"unsupported legacy asset id: {legacy_id}")

        prefix = match.group(1).upper()
        requirement_id = str(payload.get("requirementId") or payload.get("reqId") or "")
        if not requirement_id:
            requirement_id = self._requirement_id_from_path(source)
        if not requirement_id:
            raise ValueError(f"legacy asset has no requirement id: {source}")

        asset_type = LEGACY_TYPES[prefix]
        number = match.group(2)
        data = dict(payload)
        title = str(data.pop("title", source.stem))
        data.pop("id", None)
        data.pop("reqId", None)
        data.pop("requirementId", None)
        data.pop("legacyId", None)

        return Asset(
            id=f"asset-{number}",
            legacy_id=legacy_id,
            type=asset_type,
            requirement_id=requirement_id,
            title=title,
            data=data,
        )

    @staticmethod
    def _requirement_id_from_path(path: Path) -> str | None:
        for parent in path.parents:
            if re.match(r"^REQ-[A-Za-z0-9-]+$", parent.name):
                return parent.name
        return None


def migrate_requirement(req_dir: str | Path) -> dict[str, Any]:
    root = Path(req_dir)
    reader = LegacyAssetReader()
    migrated = 0
    files: list[str] = []

    for source in sorted(root.rglob("*.yaml")):
        if source.name == "manifest.yaml":
            continue
        try:
            asset = reader.read(source)
        except ValueError:
            continue

        target_dir = root / {
            "testcase": "testcase",
            "code_review": "review",
            "completeness_review": "review",
            "coverage": "coverage",
        }[asset.type]
        target_dir.mkdir(parents=True, exist_ok=True)
        target = target_dir / f"{_safe_filename(asset.title)}.yaml"
        target.write_text(
            yaml.safe_dump(asset.to_dict(), allow_unicode=True, sort_keys=False),
            encoding="utf-8",
        )
        migrated += 1
        files.append(str(target.relative_to(root)).replace("\\", "/"))

    manifest = ManifestStore(root / "manifest.yaml")
    payload = manifest.load()
    payload.setdefault("migration", []).append(
        {
            "kind": "legacy-assets",
            "migrated": migrated,
            "files": files,
        }
    )
    manifest.save(payload)
    return {"migrated": migrated, "files": files}


def _safe_filename(value: str) -> str:
    value = re.sub(r'[\\/:*?"<>|]+', "-", value).strip(" .-")
    return value or "asset"
