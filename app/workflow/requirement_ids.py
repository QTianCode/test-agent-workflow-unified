from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from pathlib import Path


NAME_PATTERN = re.compile(r"^[A-Za-z0-9_-]+$")
FULL_ID_PATTERN = re.compile(r"^(REQ|RUN)-[A-Za-z0-9_-]+$")


def requirement_id_for_new_request(
    name: str | None,
    *,
    requirements_root: str | Path,
    now: datetime | None = None,
) -> str:
    """Build the dated requirement ID from the user-provided final name."""
    if not name or not str(name).strip():
        raise ValueError("新建需求必须指定名称 suffix，例如 order_lock")

    value = str(name).strip()
    root = Path(requirements_root)
    if FULL_ID_PATTERN.fullmatch(value):
        if (root / value).is_dir():
            return value
        raise ValueError(
            "新建需求只能指定最后的名称 suffix，不要传完整 REQ-* 或 RUN-* ID"
        )
    if not NAME_PATTERN.fullmatch(value):
        raise ValueError("需求名称只能包含字母、数字、下划线或连字符")

    current = now or datetime.now(timezone.utc) + timedelta(hours=8)
    return f"REQ-{current.strftime('%Y%m%d')}-{value}"
