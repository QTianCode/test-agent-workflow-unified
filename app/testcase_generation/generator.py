from __future__ import annotations

import re
from typing import Any


SCENARIO_TYPES = ("functional", "negative", "boundary", "regression")
SCENARIO_LABELS = {
    "functional": "正常场景",
    "negative": "异常场景",
    "boundary": "边界场景",
    "regression": "回归场景",
}
_SLUG_RE = re.compile(r"[^a-z0-9]+")


def _slug(value: str) -> str:
    text = _SLUG_RE.sub("-", value.lower()).strip("-")
    return text or "req"


def _asset_code(asset_id: str) -> str:
    """从资产 ID 取短码，保证同一需求下不同资产生成的用例 ID 不撞车。"""
    text = asset_id
    if text.startswith("asset-req-"):
        text = text[len("asset-req-"):]
    return _slug(text)[:24] or "req"


def generate_cases(requirement: dict[str, Any]) -> list[dict[str, Any]]:
    """按验收标准逐条产出用例骨架；内容字段留空，等 Agent 按 SKILL 填写。

    需求没有 acceptance 时（旧资产）回退为四个场景骨架，并在 reviewNotes 里
    明确要求回工具① 补验收标准。ID 只由需求 ID 与序号决定，重跑稳定。
    """
    requirement_id = str(requirement.get("requirementId") or "RUN-standalone")
    asset_id = str(requirement.get("id") or "asset-req")
    title = str(requirement.get("title") or "未命名需求")
    claims = [
        item
        for item in requirement.get("claims") or []
        if isinstance(item, dict) and item.get("id")
    ]
    fallback_claim_ids = [str(item["id"]) for item in claims]
    acceptance = [
        str(item).strip()
        for item in requirement.get("acceptance") or []
        if str(item).strip()
    ]
    refs = requirement.get("acceptanceRefs") or []

    cases: list[dict[str, Any]] = []
    if acceptance:
        for ordinal, text in enumerate(acceptance, 1):
            index = ordinal - 1
            case_refs: list[str] = []
            if index < len(refs) and isinstance(refs[index], list):
                case_refs = [str(item) for item in refs[index]]
            if not case_refs:
                case_refs = fallback_claim_ids
            cases.append(
                _shell(
                    ordinal=ordinal,
                    requirement_id=requirement_id,
                    asset_id=asset_id,
                    title=title,
                    suffix=f"验收{ordinal:02d}",
                    scenario_type="functional",
                    case_refs=case_refs,
                    acceptance_index=index,
                    acceptance_text=text,
                    notes=[
                        "骨架由代码按验收标准生成，需 Agent 补充可执行步骤与机读断言。",
                        "scenarioType 与 priority 为初值，必须由 Agent 按场景拆解表复核。",
                    ],
                )
            )
        return cases

    for ordinal, scenario_type in enumerate(SCENARIO_TYPES, 1):
        cases.append(
            _shell(
                ordinal=ordinal,
                requirement_id=requirement_id,
                asset_id=asset_id,
                title=title,
                suffix=SCENARIO_LABELS[scenario_type],
                scenario_type=scenario_type,
                case_refs=fallback_claim_ids,
                acceptance_index=None,
                acceptance_text="",
                notes=[
                    "需求资产缺少 acceptance：请回工具① 补验收标准后重新生成本工具产物。",
                    "本骨架不含可判定预期，内容字段必须由 Agent 补齐。",
                ],
            )
        )
    return cases


def _shell(
    *,
    ordinal: int,
    requirement_id: str,
    asset_id: str,
    title: str,
    suffix: str,
    scenario_type: str,
    case_refs: list[str],
    acceptance_index: int | None,
    acceptance_text: str,
    notes: list[str],
) -> dict[str, Any]:
    return {
        "id": f"asset-tc-{_slug(requirement_id)}-{_asset_code(asset_id)}-{ordinal:03d}",
        "type": "testcase",
        "requirementId": requirement_id,
        "requirementAssetId": asset_id,
        "title": f"{title}-{suffix}",
        "scenarioType": scenario_type,
        "priority": "P1",
        "expectedResult": "",
        "steps": [],
        "expected": [],
        "preconditions": [],
        "acceptanceIndex": acceptance_index,
        "acceptanceText": acceptance_text,
        "acceptanceRefs": list(case_refs),
        "sourceClaimIds": list(case_refs),
        "analysisStatus": "draft",
        "pendingAgent": [
            "scenarioType",
            "priority",
            "preconditions",
            "steps",
            "expected",
            "expectedResult",
        ],
        "reviewNotes": list(notes),
    }
