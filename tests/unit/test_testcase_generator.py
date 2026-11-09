from app.testcase_generation.generator import generate_cases


def test_generator_creates_four_scenario_drafts_from_requirement_claims() -> None:
    cases = generate_cases(
        {
            "id": "asset-req-001",
            "requirementId": "REQ-001",
            "title": "履约中状态",
            "claims": [
                {
                    "id": "C-001",
                    "text": "订单进入履约中状态",
                    "classification": "fact",
                    "evidence": [],
                }
            ],
        }
    )

    assert [item["scenarioType"] for item in cases] == [
        "functional",
        "negative",
        "boundary",
        "regression",
    ]
    assert all(item["type"] == "testcase" for item in cases)
    assert all("C-001" in item["sourceClaimIds"] for item in cases)
    assert all(item["status"] == "needs_agent_review" for item in cases)
