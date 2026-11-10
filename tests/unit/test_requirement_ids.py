from datetime import datetime

import pytest

from app.workflow.requirement_ids import requirement_id_for_new_request


def test_new_requirement_id_uses_local_date_and_user_suffix(tmp_path) -> None:
    result = requirement_id_for_new_request(
        "order_lock",
        requirements_root=tmp_path,
        now=datetime(2026, 11, 10, 9, 0),
    )

    assert result == "REQ-20261110-order_lock"


def test_new_requirement_rejects_full_id(tmp_path) -> None:
    with pytest.raises(ValueError, match="只能指定最后的名称"):
        requirement_id_for_new_request(
            "REQ-20261110-order_lock",
            requirements_root=tmp_path,
            now=datetime(2026, 11, 10, 9, 0),
        )


def test_existing_requirement_id_remains_referenceable(tmp_path) -> None:
    (tmp_path / "REQ-20261109-order_lock").mkdir()

    assert requirement_id_for_new_request(
        "REQ-20261109-order_lock",
        requirements_root=tmp_path,
    ) == "REQ-20261109-order_lock"
