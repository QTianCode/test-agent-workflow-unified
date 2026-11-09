from __future__ import annotations

from typing import Any


SCENARIOS = (
    ("functional", "正常场景"),
    ("negative", "异常场景"),
    ("boundary", "边界场景"),
    ("regression", "回归场景"),
)


def generate_cases(requirement: dict[str, Any]) -> list[dict[str, Any]]:
    requirement_id = str(requirement.get("requirementId") or "RUN-standalone")
    title = str(requirement.get("title") or "未命名需求")
    claims = [
        item for item in requirement.get("claims") or []
        if isinstance(item, dict) and item.get("id")
    ]
    claim_ids = [str(item["id"]) for item in claims]
    claim_text = "；".join(str(item.get("text") or "") for item in claims).strip()
    cases: list[dict[str, Any]] = []
    for index, (scenario_type, label) in enumerate(SCENARIOS, 1):
        cases.append(
            {
                "id": f"asset-tc-{requirement_id.lower().replace('-', '-')}-{index:03d}",
                "type": "testcase",
                "requirementId": requirement_id,
                "title": f"{title}-{label}",
                "scenarioType": scenario_type,
                "priority": "P1" if scenario_type == "functional" else "P2",
                "expectedResult": f"围绕以下已记录事实验证{label}：{claim_text or '待 Agent 补充'}",
                "steps": [],
                "expected": [],
                "sourceClaimIds": claim_ids,
                "status": "needs_agent_review",
                "reviewNotes": [
                    "需要 Agent 补充可执行步骤和语义 locator。",
                    "未从自然语言摘要推断未记录的异常处理规则。",
                ],
            }
        )
    return cases
