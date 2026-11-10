from app.testcase_generation.generator import generate_cases


def _requirement() -> dict:
    return {
        "id": "asset-req-fulfillment-status",
        "requirementId": "REQ-001",
        "title": "履约中状态",
        "acceptance": [
            "商家有责取消时，锁单必须先进入「履约中」",
            "未按时送达时，锁单必须保持「履约中」",
        ],
        "acceptanceRefs": [["C-001", "C-002"], ["C-003"]],
        "claims": [
            {"id": "C-001", "text": "商家有责取消先进入履约中"},
            {"id": "C-002", "text": "仅商家有责取消会进入履约中"},
        ],
    }


def test_generator_creates_one_shell_per_acceptance_item() -> None:
    cases = generate_cases(_requirement())

    assert len(cases) == 2
    assert [case["acceptanceIndex"] for case in cases] == [0, 1]
    assert [case["id"] for case in cases] == [
        "asset-tc-req-001-fulfillment-status-001",
        "asset-tc-req-001-fulfillment-status-002",
    ]
    assert cases[0]["acceptanceRefs"] == ["C-001", "C-002"]
    assert cases[1]["acceptanceRefs"] == ["C-003"]
    assert cases[0]["acceptanceText"] == "商家有责取消时，锁单必须先进入「履约中」"
    assert all(case["analysisStatus"] == "draft" for case in cases)
    assert all(case["steps"] == [] and case["expected"] == [] for case in cases)
    assert all(case["expectedResult"] == "" for case in cases)
    assert all(case["type"] == "testcase" for case in cases)


def test_generator_ids_are_stable_across_calls() -> None:
    first = [case["id"] for case in generate_cases(_requirement())]
    second = [case["id"] for case in generate_cases(_requirement())]

    assert first == second


def test_generator_falls_back_to_scenario_shells_without_acceptance() -> None:
    cases = generate_cases(
        {
            "requirementId": "REQ-002",
            "title": "旧需求",
            "claims": [{"id": "C-009", "text": "订单进入履约中状态"}],
        }
    )

    assert [case["scenarioType"] for case in cases] == [
        "functional",
        "negative",
        "boundary",
        "regression",
    ]
    assert all(case["acceptanceIndex"] is None for case in cases)
    assert all(case["sourceClaimIds"] == ["C-009"] for case in cases)
    assert any("acceptance" in note for case in cases for note in case["reviewNotes"])
