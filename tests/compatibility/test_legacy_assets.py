from pathlib import Path

import yaml

from app.assets.migration import LegacyAssetReader, migrate_requirement


def _write(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.safe_dump(payload, allow_unicode=True, sort_keys=False), encoding="utf-8")


def test_legacy_reader_maps_prefix_to_new_type(tmp_path: Path) -> None:
    path = tmp_path / "REQ-026" / "testcases" / "TC-02601-订单查询.yaml"
    _write(
        path,
        {
            "id": "TC-02601",
            "title": "订单查询",
            "reqId": "REQ-026",
            "type": "functional",
        },
    )

    asset = LegacyAssetReader().read(path)

    assert asset.id == "asset-02601"
    assert asset.legacy_id == "TC-02601"
    assert asset.type == "testcase"
    assert asset.requirement_id == "REQ-026"


def test_migration_preserves_legacy_file_and_writes_new_asset(tmp_path: Path) -> None:
    req_dir = tmp_path / "REQ-026"
    source = req_dir / "impact" / "IMP-02601-订单查询.yaml"
    _write(
        source,
        {
            "id": "IMP-02601",
            "title": "订单查询影响",
            "reqId": "REQ-026",
            "risks": [],
        },
    )

    result = migrate_requirement(req_dir)

    target = req_dir / "review" / "订单查询影响.yaml"
    assert target.is_file()
    assert source.is_file()
    assert result["migrated"] == 1
    migrated = yaml.safe_load(target.read_text(encoding="utf-8"))
    assert migrated["legacyId"] == "IMP-02601"
    assert migrated["type"] == "code_review"
