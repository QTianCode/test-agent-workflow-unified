"""失败归因：镜像契约、证据不足不猜、全程脱敏。

fixture 形状以**真实归档**为准（`ui-auto-agent/reports/**`）：
`flow-report.v2` 的 `steps[]`/`failureSummary`/`handoff`，以及
`run-analysis.v1` 的 `attribution`/`failedStep`/`environment`。
"""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import pytest
import yaml

from app.workflow.compat import attribution as attr
from app.workflow.compat.fingerprints import redact, redact_payload

PROJECT_ROOT = Path(__file__).resolve().parents[2]
COVERAGE_SCHEMA = PROJECT_ROOT / "schemas" / "coverage.schema.json"


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ── fixture 构造 ──────────────────────────────────────────────────────────────


def _entry(*, status="failed", code=None, message=None, provided=None, kind="action", attempts=None, network=None, frame=None, locator=None, evidence=None):
    """按真实 flow-report.v2 形状拼一次失败执行。"""
    step: dict = {"id": "step-1", "title": "步骤一", "status": status, "kind": kind}
    if code or message:
        step["error"] = {"code": code, "message": message}
    if attempts is not None:
        step["attempts"] = attempts
    if evidence:
        step["evidence"] = evidence
    if network is not None:
        step["diagnostics"] = {"network-summary": {"failedRequests": network, "recentResponses": []}}
    if frame is not None:
        step["frame"] = frame

    report: dict = {"schemaVersion": "flow-report.v2", "status": status, "steps": [step]}
    if status == "failed":
        report["failureSummary"] = {
            "stepIndex": 1,
            "stepId": "step-1",
            "title": "步骤一",
            "code": code,
            "message": message,
            **({"attribution": provided} if provided else {}),
        }
    if locator is not None:
        report["handoff"] = {"locator": locator, "lastSuccessfulStepId": "step-0", "failedStepId": "step-1"}
    return {
        "testcase_id": "TC-9001",
        "case_name": "order-query",
        "run_id": "20260912-1000-na-abc123",
        "status": status,
        "report": report,
        "analysis": {
            "schemaVersion": "run-analysis.v1",
            "environment": {"browser": "chromium", "platform": "win32", "nodeVersion": "v22.22.2", "scriptVersion": "v001"},
        },
    }


# 七类 fixture
ELEMENT_NOT_FOUND = _entry(code="NOT_FOUND", message="locator matched no element", locator={"state": "not-found", "matchCount": 0})
ASSERTION_FAILED = _entry(code="ASSERTION_FAILED", message="expected 待发货 got 已发货", kind="assertion")
IFRAME_EMPTY = _entry(code="FRAME_CONTENT_UNAVAILABLE", message="frame content unavailable")
SITE_UNREACHABLE = _entry(network=[{"method": "GET", "failure": "net::ERR_CONNECTION_REFUSED"}])
HARNESS_BROKEN = _entry(code="INTERNAL_ERROR", message="driver crashed")
CANCELLED = _entry(code="CANCELLED", message="aborted by user")
INSUFFICIENT = _entry()


# ── 镜像：与外部契约不漂移 ────────────────────────────────────────────────────


def test_code_map_mirrors_the_harness_exactly():
    """映射必须与外部逐条一致；外部改了我们也要改。

    这条测试的价值在于"漂移会失败"——两侧口径不一致时，同一个失败会被
    两个报告说成两件事，用户无从判断该信哪个。
    """
    assert attr.ATTRIBUTION_BY_CODE == {
        "NOT_FOUND": "locator",
        "AMBIGUOUS_LOCATOR": "locator",
        "LOCATOR_UNRESOLVED": "locator",
        "STALE_REF": "locator",
        "FRAME_NOT_FOUND": "locator",
        "FRAME_CONTENT_UNAVAILABLE": "locator",
        "NOT_ACTIONABLE": "locator",
        "ASSERTION_FAILED": "assertion",
        "NAVIGATION_FAILED": "site",
        "TIMEOUT": "site",
        "UNAUTHORIZED": "site",
        "DRIVER_CRASH": "harness",
        "INTERNAL_ERROR": "harness",
        "UNSUPPORTED_CAPABILITY": "harness",
        "SESSION_NOT_FOUND": "harness",
        "SESSION_CLEANUP_FAILED": "harness",
        "CANCELLED": "cancelled",
    }


def test_labels_mirror_the_harness_exactly():
    assert attr.ATTRIBUTION_LABELS == {
        "locator": "定位失效",
        "assertion": "断言不符",
        "site": "站点问题",
        "harness": "工具缺陷",
        "cancelled": "已取消",
        "unknown": "未分类",
    }


def test_every_mapped_value_is_a_declared_attribution():
    for code, name in attr.ATTRIBUTION_BY_CODE.items():
        assert name in attr.ATTRIBUTIONS, code


def test_unregistered_code_is_unknown_not_a_guess():
    assert attr.classify_code("SOMETHING_NEW") == "unknown"
    assert attr.classify_code(None) == "unknown"


# ── 七类 fixture ──────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("fixture", "expected"),
    [
        (ELEMENT_NOT_FOUND, "locator"),
        (ASSERTION_FAILED, "assertion"),
        (IFRAME_EMPTY, "locator"),
        (SITE_UNREACHABLE, "site"),
        (HARNESS_BROKEN, "harness"),
        (CANCELLED, "cancelled"),
        (INSUFFICIENT, "unknown"),
    ],
)
def test_seven_fixture_classes_are_stable(fixture, expected):
    entry = attr.build_result_entry(**fixture)

    assert entry["attribution"] == expected


def test_element_not_found_is_attributed_by_code_map():
    entry = attr.build_result_entry(**ELEMENT_NOT_FOUND)

    assert entry["attribution"] == "locator"
    assert entry["error"]["attributionSource"] == "code"
    assert entry["failedStep"]["code"] == "NOT_FOUND"


def test_site_unreachable_comes_from_the_real_network_field():
    """计划要求"HTTP 5xx → site"，但真实证据里没有 HTTP 状态码。

    真实可用的是 `net::ERR_*` 失败串，所以站点类归因走它；
    缺 HTTP 状态码这件事由 missingEvidence 如实报出。
    """
    entry = attr.build_result_entry(**SITE_UNREACHABLE)

    assert entry["attribution"] == "site"
    assert entry["error"]["attributionSource"] == "signal"
    assert "ERR_CONNECTION_REFUSED" in entry["error"]["attributionReason"]


def test_blocked_by_client_is_harness_not_site():
    """被扩展/客户端拦下是环境问题，赖到站点头上会误导排查方向。"""
    entry = attr.build_result_entry(
        **_entry(network=[{"method": "GET", "failure": "net::ERR_BLOCKED_BY_CLIENT.Inspector"}])
    )

    assert entry["attribution"] == "harness"


def test_insufficient_evidence_lists_what_is_missing():
    """unknown 不能是个死胡同：必须说清缺哪份证据。"""
    entry = attr.build_result_entry(**INSUFFICIENT)

    assert entry["attribution"] == "unknown"
    missing = entry["error"]["missingEvidence"]
    assert missing, "unknown 必须列出缺失证据"
    assert any("错误码" in item for item in missing)
    # 明确告知"当前 harness 不提供 HTTP 状态码"，避免被误读成我们漏读了
    assert any("HTTP 状态码" in item for item in missing)


def test_harness_provided_attribution_wins_over_local_derivation():
    fixture = _entry(code="NOT_FOUND", provided="locator")
    entry = attr.build_result_entry(**fixture)

    assert entry["error"]["attributionSource"] == "harness"


def test_conflicting_evidence_downgrades_to_unknown_and_keeps_both_sides():
    """harness 说是 assertion，错误码指向 locator —— 不强行二选一。"""
    fixture = _entry(code="NOT_FOUND", provided="assertion")

    entry = attr.build_result_entry(**fixture)

    assert entry["attribution"] == "unknown"
    assert entry["error"]["attributionSource"] == "conflict"
    conflicts = entry["error"]["attributionConflicts"]
    assert "harness=assertion" in conflicts
    assert "code:NOT_FOUND=locator" in conflicts


def test_passed_result_carries_no_attribution():
    """通过还带归因是自相矛盾的记录。"""
    entry = attr.build_result_entry(**_entry(status="passed"))

    assert "attribution" not in entry
    assert entry["status"] == "passed"


# ── 重试：只记录，不执行 ──────────────────────────────────────────────────────


def test_retry_record_distinguishes_attempts_from_executions():
    fixture = _entry(
        code="TIMEOUT",
        attempts=[
            {"attempt": 1, "code": "TIMEOUT", "outcome": "retried", "reason": "transient:TIMEOUT"},
            {"attempt": 2, "code": "TIMEOUT", "outcome": "abandoned", "reason": "step-attempt-budget-exhausted"},
        ],
    )

    entry = attr.build_result_entry(**fixture)
    retry = entry["retry"]

    assert retry["failedAttempts"] == 2
    assert retry["attemptCount"] == 3, "真实执行次数 = 失败尝试数 + 1"
    assert retry["owner"] == "harness", "重试策略属于 harness，本地不复制阈值"
    assert retry["recovered"] is False


def test_no_retry_leaves_no_retry_field():
    entry = attr.build_result_entry(**ELEMENT_NOT_FOUND)

    assert "retry" not in entry


def test_retry_reason_is_redacted():
    fixture = _entry(
        code="TIMEOUT",
        attempts=[{"attempt": 1, "code": "TIMEOUT", "outcome": "retried", "reason": "retry against 13535333555"}],
    )

    entry = attr.build_result_entry(**fixture)

    assert "13535333555" not in json.dumps(entry, ensure_ascii=False)


# ── 脱敏 ──────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("raw", "leak"),
    [
        ("订单号 20260901114600123456 已创建", "20260901114600123456"),
        ("phone=13535333555", "13535333555"),
        ("https://x.com/order?id=1&token=sk-abcdefgh12345678", "sk-abcdefgh12345678"),
        ("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9abcdefghij", "eyJhbGciOiJIUzI1NiJ9abcdefghij"),
        ("Cookie: SESSION=abc123def456ghi789jkl", "abc123def456ghi789jkl"),
        ("https://x.com/a#access_token=secretvalue12345678", "secretvalue12345678"),
    ],
)
def test_redact_covers_the_categories_the_plan_requires(raw, leak):
    """URL query/hash、token、cookie、手机号、订单号、密钥都不得原样留下。"""
    cleaned = redact(raw)

    assert leak not in cleaned
    assert "***" in cleaned


def test_redact_payload_masks_unsafe_keys_but_keeps_the_key_name():
    payload = {
        "phone": "13535333555",
        "password": "p@ssw0rd",
        "orderNo": "20260901114600123456",
        "note": "联系 13535333555",
        "safe": "chromium",
    }

    cleaned = redact_payload(payload)

    assert cleaned["phone"] == "***"
    assert cleaned["password"] == "***"
    assert cleaned["orderNo"] == "***"
    assert "13535333555" not in cleaned["note"]
    assert cleaned["safe"] == "chromium"
    # 键名保留：掩码之后仍应能看出"这里原本有个人信息"
    assert "phone" in cleaned


def test_result_entry_never_leaks_inputs_into_cov():
    """外部报告的 inputs.phone 是明文，正是必须由我们这侧拦住的地方。"""
    fixture = _entry(code="NOT_FOUND", locator={"state": "not-found", "matchCount": 0})
    fixture["report"]["inputs"] = {"phone": "13535333555", "password": "***REDACTED***"}
    fixture["report"]["steps"][0]["evidence"] = [
        {"kind": "screenshot", "path": "evidence/attempt-001/screenshots/s.png", "description": "失败 13535333555"}
    ]

    entry = attr.build_result_entry(**fixture)
    dumped = json.dumps(entry, ensure_ascii=False)

    assert "13535333555" not in dumped
    assert "inputs" not in entry, "COV 不该承载 harness 的原始入参"


# ── 汇总与展示顺序 ────────────────────────────────────────────────────────────


def test_failures_are_displayed_before_passes_and_by_owner():
    results = [
        {"testcaseId": "TC-1", "status": "passed"},
        {"testcaseId": "TC-2", "status": "failed", "attribution": "harness"},
        {"testcaseId": "TC-3", "status": "failed", "attribution": "assertion"},
        {"testcaseId": "TC-4", "status": "failed", "attribution": "locator"},
    ]

    ordered = [item["testcaseId"] for item in attr.sort_failures(results)]

    assert ordered == ["TC-3", "TC-4", "TC-2", "TC-1"]


def test_summarize_reports_distribution_and_unattributed_gaps():
    results = [
        attr.build_result_entry(**ELEMENT_NOT_FOUND),
        attr.build_result_entry(**ASSERTION_FAILED),
        attr.build_result_entry(**INSUFFICIENT),
        {**attr.build_result_entry(**_entry(status="passed"))},
    ]

    summary = attr.summarize(results)

    assert summary["total"] == 4
    assert summary["failed"] == 3
    assert summary["passed"] == 1
    assert summary["byAttribution"] == {"assertion": 1, "locator": 1, "unknown": 1}
    assert summary["unattributed"] == ["TC-9001"]
    assert summary["missingEvidence"], "有未分类失败时必须给出缺失证据清单"


# ── schema ────────────────────────────────────────────────────────────────────


def _validate(path: Path) -> tuple[bool, list[str]]:
    validator = _load("attr_root_validate", PROJECT_ROOT / "validate.py")
    return validator.validate_asset(path, ascii_mode=True)


def test_extended_result_passes_the_coverage_schema(tmp_path: Path):
    entry = attr.build_result_entry(
        **_entry(
            code="NOT_FOUND",
            attempts=[{"attempt": 1, "code": "NOT_FOUND", "outcome": "abandoned", "reason": "non-retryable:NOT_FOUND"}],
            locator={"state": "not-found", "matchCount": 0},
            evidence=[{"kind": "screenshot", "path": "evidence/attempt-001/screenshots/s.png"}],
        )
    )
    path = tmp_path / "COV-900.yaml"
    path.write_text(
        yaml.safe_dump(
            {"schemaVersion": "testassets.v1", "id": "COV-900", "results": [entry]},
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )

    ok, messages = _validate(path)

    assert ok, messages


def test_legacy_result_without_new_fields_still_passes(tmp_path: Path):
    """旧资产只有四个必填字段，必须继续合法——不然历史 COV 全部失效。"""
    path = tmp_path / "COV-901.yaml"
    path.write_text(
        yaml.safe_dump(
            {
                "schemaVersion": "testassets.v1",
                "id": "COV-901",
                "results": [
                    {"testcaseId": "TC-1", "caseName": "老用例", "runId": "r1", "status": "passed"},
                    {"testcaseId": "TC-2", "caseName": "老用例", "runId": "r1", "status": "failed", "attribution": "locator"},
                ],
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )

    ok, messages = _validate(path)

    assert ok, messages


def test_unknown_attribution_is_a_schema_error(tmp_path: Path):
    """枚举外的归因必须被 schema 拦住，不能悄悄写进 COV。"""
    path = tmp_path / "COV-902.yaml"
    path.write_text(
        yaml.safe_dump(
            {
                "schemaVersion": "testassets.v1",
                "id": "COV-902",
                "results": [
                    {"testcaseId": "TC-1", "caseName": "x", "runId": "r1", "status": "failed", "attribution": "flaky"},
                ],
            },
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )

    ok, _ = _validate(path)

    assert ok is False
