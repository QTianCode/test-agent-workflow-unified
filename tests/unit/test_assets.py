from pathlib import Path

import yaml

from app.assets.manifest import ManifestStore
from app.assets.models import Asset
from app.assets.store import RequirementStore


def test_asset_type_and_requirement_id_are_required() -> None:
    asset = Asset(
        id="asset-026-001",
        type="testcase",
        requirement_id="REQ-026",
        title="订单详情页正常展示",
        data={"steps": []},
    )

    assert asset.to_dict()["type"] == "testcase"
    assert asset.to_dict()["requirementId"] == "REQ-026"


def test_asset_path_is_derived_from_requirement_and_type(tmp_path: Path) -> None:
    store = RequirementStore(tmp_path)
    path = store.asset_path("REQ-026", "testcase", "order-detail.yaml")

    assert path == tmp_path / "REQ-026" / "testcase" / "order-detail.yaml"


def test_manifest_preserves_unknown_fields(tmp_path: Path) -> None:
    manifest_path = tmp_path / "REQ-026" / "manifest.yaml"
    manifest_path.parent.mkdir()
    manifest_path.write_text(
        yaml.safe_dump(
            {
                "reqId": "REQ-026",
                "customField": {"owner": "qa"},
                "assets": {"testcase": ["testcase/order-detail.yaml"]},
            },
            sort_keys=False,
            allow_unicode=True,
        ),
        encoding="utf-8",
    )

    manifest = ManifestStore(manifest_path)
    data = manifest.load()
    data["run"] = {"status": "created"}
    manifest.save(data)

    saved = yaml.safe_load(manifest_path.read_text(encoding="utf-8"))
    assert saved["customField"] == {"owner": "qa"}
    assert saved["run"]["status"] == "created"


def test_new_asset_does_not_require_legacy_prefix() -> None:
    asset = Asset(
        id="asset-026-001",
        type="review",
        requirement_id="REQ-026",
        title="代码完成度评审",
        data={},
    )

    assert not asset.id.startswith(("TC-", "IMP-", "REV-", "COV-"))
