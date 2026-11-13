#!/usr/bin/env python3
"""结构化澄清清单的读写与自检。

清单落在 ``requirements/<REQ>/requirement/clarifications.yaml``，schema 见
``schemas/clarification.schema.json``。它把「待确认」变成可审计产物：

- question    要产品回答的问题
- evidence    原始证据（claim ID 或文件路径）
- affectedRequirementIds / affectedCaseIds  影响面
- temporaryAssumptionId  当前临时假设（对应需求资产 assumptions[].id）
- writebackTarget  产品确认后回写的位置

用法：
  python app/prd_analysis/clarification_store.py <需求目录> --check
  python app/prd_analysis/clarification_store.py <需求目录> --list
  python app/prd_analysis/clarification_store.py <需求目录> --set CLR-003=confirmed --note "..."
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any, Iterable

import yaml

FILENAME = "clarifications.yaml"
STATUSES = ("open", "confirmed", "ignored", "superseded")
SCHEMA_VERSION = "clarification.v1"
_REQUIRED = ("id", "question", "status", "affectedRequirementIds")


def path_for(req_dir: str | Path) -> Path:
    return Path(req_dir) / "requirement" / FILENAME


def load(req_dir: str | Path) -> list[dict[str, Any]]:
    path = path_for(req_dir)
    if not path.is_file():
        return []
    try:
        payload = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    except (OSError, yaml.YAMLError):
        return []
    items = payload.get("items") if isinstance(payload, dict) else None
    return [dict(item) for item in (items or []) if isinstance(item, dict)]


def save(req_dir: str | Path, items: Iterable[dict[str, Any]]) -> None:
    path = path_for(req_dir)
    path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path = Path(req_dir) / "manifest.yaml"
    requirement_id = ""
    if manifest_path.is_file():
        try:
            manifest = yaml.safe_load(manifest_path.read_text(encoding="utf-8")) or {}
        except (OSError, yaml.YAMLError):
            manifest = {}
        if isinstance(manifest, dict):
            requirement_id = str(manifest.get("reqId") or "")
    payload = {
        "schemaVersion": SCHEMA_VERSION,
        "requirementId": requirement_id or Path(req_dir).name,
        "items": [dict(item) for item in items],
    }
    path.write_text(yaml.safe_dump(payload, allow_unicode=True, sort_keys=False), encoding="utf-8")


def validate(items: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = []
    seen: set[str] = set()
    for index, item in enumerate(items):
        missing = [key for key in _REQUIRED if not item.get(key)]
        if missing:
            issues.append({"kind": "item_missing_field", "id": item.get("id") or f"#{index}", "items": missing})
            continue
        cid = str(item["id"])
        if cid in seen:
            issues.append({"kind": "duplicate_id", "id": cid})
        seen.add(cid)
        if str(item.get("status")) not in STATUSES:
            issues.append({"kind": "bad_status", "id": cid, "value": item.get("status")})
        if str(item["question"]).strip().__len__() < 8:
            issues.append({"kind": "question_too_short", "id": cid})
        if not item.get("evidence"):
            issues.append({"kind": "evidence_missing", "id": cid})
        if not item.get("writebackTarget"):
            issues.append({"kind": "writeback_missing", "id": cid})
    return issues


def summary(items: Iterable[dict[str, Any]]) -> dict[str, Any]:
    items = list(items)
    by_status = {status: sum(1 for item in items if str(item.get("status")) == status) for status in STATUSES}
    return {
        "total": len(items),
        "byStatus": by_status,
        "open": [str(item.get("id")) for item in items if str(item.get("status")) == "open"],
        "assumed": [
            str(item.get("id"))
            for item in items
            if str(item.get("status")) == "open" and item.get("temporaryAssumptionId")
        ],
        "withoutAssumption": [
            str(item.get("id"))
            for item in items
            if str(item.get("status")) == "open" and not item.get("temporaryAssumptionId")
        ],
    }


def set_status(req_dir: str | Path, clarification_id: str, status: str, note: str = "") -> dict[str, Any]:
    if status not in STATUSES:
        raise ValueError(f"status 必须是 {STATUSES} 之一")
    items = load(req_dir)
    target = next((item for item in items if str(item.get("id")) == clarification_id), None)
    if target is None:
        raise KeyError(f"未找到澄清项 {clarification_id}")
    target["status"] = status
    if note:
        target["note"] = note
    save(req_dir, items)
    return target


def main() -> int:
    parser = argparse.ArgumentParser(description="结构化澄清清单（open / confirmed / ignored / superseded）")
    parser.add_argument("req_dir")
    parser.add_argument("--list", action="store_true")
    parser.add_argument("--check", action="store_true", help="自检并输出问题清单")
    parser.add_argument("--set", help="CLR-001=confirmed")
    parser.add_argument("--note", default="")
    args = parser.parse_args()

    if args.set:
        cid, _, status = args.set.partition("=")
        payload = {"updated": set_status(args.req_dir, cid.strip(), status.strip(), args.note)}
    else:
        items = load(args.req_dir)
        payload = {"summary": summary(items), "issues": validate(items)}
        if args.list:
            payload["items"] = items
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0 if not payload.get("issues") else 1


if __name__ == "__main__":
    raise SystemExit(main())
