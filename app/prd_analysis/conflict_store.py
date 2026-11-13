#!/usr/bin/env python3
"""冲突状态机：把确定性扫描结果收进 ``manifest.yaml`` 的 ``fidelity.conflicts``。

状态：``open`` → ``confirmed``（双方确认成立并已修复）｜``accepted``（已知风险受理，带说明继续）｜``ignored``（确认不是问题）
｜``resolved``（已修复）。状态迁移只追加 ``history``，不覆盖既有记录。

用法：
  python app/prd_analysis/conflict_store.py <需求目录> --refresh
  python app/prd_analysis/conflict_store.py <需求目录> --list
  python app/prd_analysis/conflict_store.py <需求目录> --set CONFLICT-001=ignored --note "确认是同一节点"
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable

import yaml

STATUSES = ("open", "confirmed", "accepted", "ignored", "resolved")
_CLOSED = {"confirmed", "accepted", "ignored", "resolved"}
TZ_CN = timezone(timedelta(hours=8))


def _now() -> str:
    return datetime.now(TZ_CN).isoformat(timespec="seconds")


def _manifest_path(req_dir: str | Path) -> Path:
    return Path(req_dir) / "manifest.yaml"


def _load_manifest(req_dir: str | Path) -> dict[str, Any]:
    path = _manifest_path(req_dir)
    if not path.is_file():
        return {}
    try:
        payload = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError):
        return {}
    return payload if isinstance(payload, dict) else {}


def _save_manifest(req_dir: str | Path, payload: dict[str, Any]) -> None:
    path = _manifest_path(req_dir)
    path.write_text(yaml.safe_dump(payload, allow_unicode=True, sort_keys=False), encoding="utf-8")


def signature(item: dict[str, Any]) -> tuple[str, str, str]:
    return (
        str(item.get("kind") or ""),
        str((item.get("left") or {}).get("text") or ""),
        str((item.get("right") or {}).get("text") or ""),
    )


def _match_key(item: dict[str, Any]) -> frozenset[str]:
    """只按两侧文本匹配：kind 命名调整（如 node_naming_mismatch → node_name_mismatch）不应丢状态。"""
    return frozenset(
        {
            str((item.get("left") or {}).get("text") or ""),
            str((item.get("right") or {}).get("text") or ""),
        }
    )


def load(req_dir: str | Path) -> list[dict[str, Any]]:
    fidelity = _load_manifest(req_dir).get("fidelity") or {}
    conflicts = fidelity.get("conflicts") or []
    return [dict(item) for item in conflicts if isinstance(item, dict)]


def open_conflicts(req_dir: str | Path) -> list[dict[str, Any]]:
    return [item for item in load(req_dir) if str(item.get("status") or "open") not in _CLOSED]


def refresh(req_dir: str | Path) -> dict[str, Any]:
    """重新扫描并与既有记录合并：同签名保留原 id / 状态 / history，新增的记 open。"""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import conflict_scan  # type: ignore

    existing = load(req_dir)
    by_signature = {signature(item): item for item in existing}
    scanned = conflict_scan.scan(req_dir)

    next_number = 1
    for item in existing:
        cid = str(item.get("conflictId") or "")
        if cid.startswith("CONFLICT-") and cid[9:].isdigit():
            next_number = max(next_number, int(cid[9:]) + 1)

    merged: list[dict[str, Any]] = []
    now = _now()
    seen: set[tuple] = set()
    for item in scanned:
        sig = signature(item)
        seen.add(sig)
        previous = by_signature.get(sig)
        if previous is not None:
            record = {**previous, **{k: v for k, v in item.items() if k not in {"conflictId", "status", "history"}}}
            record["status"] = str(previous.get("status") or "open")
        else:
            record = dict(item)
            record["conflictId"] = f"CONFLICT-{next_number:03d}"
            next_number += 1
            record["status"] = "open"
            record["firstDetectedAt"] = now
            record["history"] = [{"at": now, "from": "", "to": "open", "note": "首次由确定性扫描检出"}]
        merged.append(record)

    vanished = [
        {**item, "status": "resolved",
         "history": list(item.get("history") or []) + [
             {"at": now, "from": str(item.get("status") or "open"), "to": "resolved", "note": "本轮扫描未再检出，自动标记 resolved"}
         ]}
        for item in existing
        if signature(item) not in seen and str(item.get("status") or "") not in _CLOSED
    ]
    merged.extend(vanished)

    manifest = _load_manifest(req_dir)
    fidelity = manifest.setdefault("fidelity", {})
    fidelity["conflicts"] = merged
    fidelity["conflictDetection"] = {
        "detectedBy": "conflict_scan（确定性）+ agent（语义核对）",
        "scannedAt": now,
        "total": len(merged),
        "open": sum(1 for item in merged if str(item.get("status")) == "open"),
        "statuses": dict(
            (status, sum(1 for item in merged if str(item.get("status")) == status)) for status in STATUSES
        ),
    }
    _save_manifest(req_dir, manifest)
    return {"total": len(merged), "open": fidelity["conflictDetection"]["open"], "conflicts": merged}


def set_status(req_dir: str | Path, conflict_id: str, status: str, note: str = "") -> dict[str, Any]:
    if status not in STATUSES:
        raise ValueError(f"status 必须是 {STATUSES} 之一，收到 {status!r}")
    manifest = _load_manifest(req_dir)
    fidelity = manifest.setdefault("fidelity", {})
    conflicts = [dict(item) for item in fidelity.get("conflicts") or [] if isinstance(item, dict)]
    target = next((item for item in conflicts if str(item.get("conflictId")) == conflict_id), None)
    if target is None:
        raise KeyError(f"未找到冲突 {conflict_id}")
    previous = str(target.get("status") or "open")
    if previous != status:
        target["status"] = status
        target.setdefault("history", []).append(
            {"at": _now(), "from": previous, "to": status, "note": note or "人工设定"}
        )
    fidelity["conflicts"] = conflicts
    detection = fidelity.setdefault("conflictDetection", {})
    detection["open"] = sum(1 for item in conflicts if str(item.get("status")) == "open")
    detection["statuses"] = dict(
        (state, sum(1 for item in conflicts if str(item.get("status")) == state)) for state in STATUSES
    )
    _save_manifest(req_dir, manifest)
    return target


def summary(req_dir: str | Path) -> dict[str, Any]:
    items = load(req_dir)
    by_status = {status: sum(1 for item in items if str(item.get("status")) == status) for status in STATUSES}
    return {
        "total": len(items),
        "byStatus": by_status,
        "open": [str(item.get("conflictId")) for item in items if str(item.get("status")) == "open"],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="冲突状态机（open / confirmed / ignored / resolved）")
    parser.add_argument("req_dir", help="需求目录")
    parser.add_argument("--refresh", action="store_true", help="重新扫描并合并")
    parser.add_argument("--list", action="store_true", help="列出冲突")
    parser.add_argument("--set", help="设置状态，格式 CONFLICT-001=ignored")
    parser.add_argument("--note", default="", help="状态变更说明")
    args = parser.parse_args()

    if args.refresh:
        payload = refresh(args.req_dir)
    elif args.set:
        cid, _, status = args.set.partition("=")
        payload = {"updated": set_status(args.req_dir, cid.strip(), status.strip(), args.note)}
    else:
        payload = {"conflicts": load(args.req_dir), **summary(args.req_dir)}
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
