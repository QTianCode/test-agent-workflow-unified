from pathlib import Path

import yaml

from validate import validate_asset


def test_new_asset_format_is_validated_by_canonical_schema(tmp_path: Path) -> None:
    path = tmp_path / "testcase.yaml"
    path.write_text(
        yaml.safe_dump(
            {
                "id": "asset-026-001",
                "type": "testcase",
                "requirementId": "REQ-026",
                "title": "订单查询",
                "steps": [],
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )

    ok, messages = validate_asset(path)

    assert ok
    assert any("asset.schema.json" in message for message in messages)


def test_canonical_asset_requires_type_and_requirement_id(tmp_path: Path) -> None:
    path = tmp_path / "invalid.yaml"
    path.write_text(
        yaml.safe_dump({"id": "asset-026-001", "title": "缺字段"}, allow_unicode=True),
        encoding="utf-8",
    )

    ok, messages = validate_asset(path)

    assert not ok
    assert any("type" in message or "requirementId" in message for message in messages)
