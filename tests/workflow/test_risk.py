"""风险驱动覆盖：评分规则、真实信号、判据强度，以及"门禁行为不变"。

两处**与计划冲突**的事实，用测试钉住，避免以后有人按计划文档又改回去：

1. 计划称"保留原有 20% 负向+边界基线"，但 `prd_gate.py` 里从来没有这条规则，
   它也不读 `testcases/`——所以 20% 是**新建**的下限，且只作 advisory。
2. 计划要求从"权限/资损"提取风险信号，但真实资产里不存在这些字段——
   匹配器保留，却不会在现有资产上产出信号（下面的测试会证明它不是靠编造数据"通过"）。
"""

from __future__ import annotations

import ast
import importlib.util
from pathlib import Path

import pytest
import yaml

from app.workflow.compat import risk

PROJECT_ROOT = Path(__file__).resolve().parents[2]
REAL_REQ = PROJECT_ROOT / "requirements" / "REQ-023-user-lock-order-gpt5-6"
REAL_REQ_IMPACT = PROJECT_ROOT / "requirements" / "REQ-024-payment-realtime-level"


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _validate(path: Path) -> tuple[bool, list[str]]:
    return _load("risk_root_validate", PROJECT_ROOT / "validate.py").validate_asset(path, ascii_mode=True)


# ── 评分 ──────────────────────────────────────────────────────────────────────


def test_levels_map_to_three_two_one():
    assert risk.level_score("high") == 3
    assert risk.level_score("medium") == 2
    assert risk.level_score("low") == 1


def test_unknown_level_falls_back_to_medium_not_zero():
    """未声明 ≠ 没风险。当成 0 会把风险悄悄抹平。"""
    assert risk.level_score("bogus") == 2
    assert risk.level_score(None) == 2


def test_score_is_the_sum_of_four_dimensions():
    scored = risk.compute_score(
        {
            "businessImpact": "high",
            "failureProbability": "medium",
            "changeSensitivity": "high",
            "dataSensitivity": "low",
        }
    )

    assert scored["score"] == 3 + 2 + 3 + 1
    assert scored["explicit"] is False
    assert scored["band"] == "high"


def test_missing_dimensions_count_as_medium():
    scored = risk.compute_score({"businessImpact": "high"})

    assert scored["dimensions"]["dataSensitivity"] == risk.DEFAULT_LEVEL
    assert scored["score"] == 3 + 2 + 2 + 2


def test_explicit_score_wins_and_is_flagged():
    """计划示例里 high/medium/high/low 配 score: 8，而求和是 9。

    两者不一致；本实现选择可解释的求和 + 显式覆盖，并把"这是显式值"标出来。
    """
    scored = risk.compute_score(
        {
            "businessImpact": "high",
            "failureProbability": "medium",
            "changeSensitivity": "high",
            "dataSensitivity": "low",
            "score": 8,
        }
    )

    assert scored["score"] == 8
    assert scored["explicit"] is True


def test_out_of_range_explicit_score_is_ignored():
    """越界的显式分数不能把风险档位拉低。"""
    scored = risk.compute_score({"businessImpact": "high", "score": 999})

    assert scored["score"] == 3 + 2 + 2 + 2
    assert scored["explicit"] is False


@pytest.mark.parametrize(("score", "band"), [(12, "high"), (9, "high"), (8, "medium"), (7, "medium"), (4, "low")])
def test_band_thresholds(score, band):
    assert risk.risk_band(score) == band


def test_empty_profile_is_medium_band():
    assert risk.compute_score(None)["score"] == 8


# ── 信号档位：不要把"单维信号"套四维分档 ─────────────────────────────────────


def test_single_high_signal_counts_as_high_risk():
    """回归：曾经用 risk_band(分数) 判信号档位，而单维信号分数只有 3，
    被 4–12 的分档一律判成 low，于是"高风险的金额信号"根本进不了高风险统计。
    """
    signal = {"kind": "money", "level": "high", "score": risk.level_score("high")}

    assert risk.is_high_risk(signal) is True
    assert risk.risk_band(signal["score"]) == "low"  # 四维分档本来就管不着单维信号


# ── 合成夹具 ──────────────────────────────────────────────────────────────────


def _write(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.safe_dump(payload, allow_unicode=True, sort_keys=False), encoding="utf-8")


def _make_req(tmp_path: Path, *, tcs=None, fields=None, conflicts=None, manifest=None, impact=None, review=None) -> Path:
    req = tmp_path / "REQ-900"
    _write(
        req / "requirement" / "REQ-900-订单.yaml",
        {
            "schemaVersion": "testassets.v1",
            "id": "REQ-900",
            "title": "订单",
            "summary": "x",
            "acceptance": ["a"],
            # source 形状照真实资产：kind + path 必填，section/images 可选
            "source": {"kind": "html", "path": "source/prd.normalized.md", "section": "订单", "images": ["p.png"]},
            "fields": fields if fields is not None else [],
            **( {"conflicts": conflicts} if conflicts else {}),
        },
    )
    for index, tc in enumerate(tcs or []):
        payload = {
            "schemaVersion": "testassets.v1",
            "id": f"TC-90{index:02d}",
            "reqId": "REQ-900",
            "title": tc.get("title", "用例"),
            "priority": "P0",
            "type": tc.get("type", "functional"),
            # 步骤形状照真实 TC：action 是字符串枚举，target 承载 URL/locator
            "steps": [{"step": 1, "action": "navigate", "target": {"url": "https://example.com"}}],
            "expectedResult": tc.get("expectedResult", "结果"),
            "expected": [{"kind": "visible", "locator": {"kind": "text", "text": "x"}}],
        }
        if tc.get("automationException"):
            payload["automationException"] = tc["automationException"]
        _write(req / "testcases" / f"{payload['id']}.yaml", payload)
    if manifest is not None:
        _write(req / "manifest.yaml", manifest)
    if impact:
        _write(req / "impact" / "IMP-900.yaml", impact)
    if review:
        _write(req / "review" / "REV-900.yaml", review)
    return req


# ── 信号提取 ──────────────────────────────────────────────────────────────────


def test_money_fields_produce_a_high_risk_signal(tmp_path):
    req = _make_req(tmp_path, fields=[{"name": "违约赔偿金额", "type": "money", "required": False}])

    signals = risk.extract_signals(req)

    money = [signal for signal in signals if signal["kind"] == "money"]
    assert money and money[0]["level"] == "high"
    assert "违约赔偿金额" in money[0]["keywords"], "字段名要进关键词，否则覆盖判据过于宽松"


def test_open_conflicts_are_high_risk_and_resolved_ones_are_ignored(tmp_path):
    req = _make_req(
        tmp_path,
        conflicts=[
            {"conflictId": "C-1", "kind": "boundary", "left": {"text": "租期≤90", "sourceRef": "a"}, "right": {"text": "租期≥90", "sourceRef": "b"}, "status": "open", "impactAssets": ["REQ-900"]},
            {"conflictId": "C-2", "kind": "boundary", "left": {"text": "x", "sourceRef": "a"}, "right": {"text": "y", "sourceRef": "b"}, "status": "resolved", "impactAssets": ["REQ-900"]},
        ],
    )

    conflicts = [signal for signal in risk.extract_signals(req) if signal["kind"] == "conflict_open"]

    assert len(conflicts) == 1
    assert "C-1" in conflicts[0]["evidence"][0]


def test_pending_confirmation_and_manifest_conflicts_are_picked_up(tmp_path):
    req = _make_req(
        tmp_path,
        manifest={
            "schemaVersion": "testassets.v1",
            "reqId": "REQ-900",
            "fidelity": {
                "assets": {"testcase": {"status": "complete", "pendingConfirmation": ["回调幂等", "失败补偿"]}},
                "conflicts": [{"conflictId": "C-9", "kind": "expression_mismatch", "status": "open", "impactAssets": ["UI-900"]}],
            },
        },
    )

    kinds = {signal["kind"] for signal in risk.extract_signals(req)}

    assert "pending_confirmation" in kinds
    assert "conflict_open" in kinds


def test_impact_and_review_high_risks_are_picked_up(tmp_path):
    req = _make_req(
        tmp_path,
        impact={"schemaVersion": "testassets.v1", "id": "IMP-900", "risks": [{"risk": "异步链路可能提前判定完成", "level": "high"}]},
        review={"schemaVersion": "testassets.v1", "id": "REV-900", "findings": [{"title": "并发写", "issues": [{"severity": "high", "description": "缺少幂等"}]}]},
    )

    kinds = {signal["kind"] for signal in risk.extract_signals(req)}

    assert "impact_high_risk" in kinds
    assert "review_high_risk" in kinds


def test_same_signal_is_deduped_and_keeps_all_sources(tmp_path):
    """同类信号重复出现会把高风险覆盖率算歪；合并时保留全部来源。"""
    req = _make_req(
        tmp_path,
        fields=[
            {"name": "赔偿金额", "type": "money", "required": False},
            {"name": "违约金比例", "type": "decimal", "required": False},
        ],
    )

    money = [signal for signal in risk.extract_signals(req) if signal["kind"] == "money"]

    assert len(money) == 1
    assert len(money[0]["sources"]) == 1  # 同一资产内的同名字段合并为一条


def test_manifest_conflicts_from_a_different_source_do_not_merge_into_asset_conflicts(tmp_path):
    """来源不同、资产不同 → 保持两条，避免把两个冲突算成一个。"""
    req = _make_req(
        tmp_path,
        conflicts=[
            {"conflictId": "C-1", "kind": "k", "left": {"text": "a", "sourceRef": "r"}, "right": {"text": "b", "sourceRef": "r"}, "status": "open", "impactAssets": ["REQ-900"]},
        ],
        manifest={
            "schemaVersion": "testassets.v1",
            "reqId": "REQ-900",
            "fidelity": {"conflicts": [{"conflictId": "C-2", "kind": "k", "status": "open", "impactAssets": ["UI-900"]}]},
        },
    )

    conflicts = [signal for signal in risk.extract_signals(req) if signal["kind"] == "conflict_open"]

    assert len(conflicts) == 2


# ── 覆盖指标 ──────────────────────────────────────────────────────────────────


def test_negative_boundary_ratio_and_automation_metrics(tmp_path):
    req = _make_req(
        tmp_path,
        tcs=[
            {"type": "functional"},
            {"type": "negative"},
            {"type": "boundary"},
            {"type": "regression"},
        ],
    )

    coverage = risk.coverage_metrics(req)

    assert coverage["metrics"]["negativeBoundaryRatio"] == 0.5
    assert coverage["counts"]["negativeBoundary"] == 2
    assert coverage["metrics"]["automatedCoverage"] == 0.0


def test_compiled_and_executed_coverage_come_from_real_products(tmp_path):
    req = _make_req(tmp_path, tcs=[{"type": "functional"}, {"type": "negative"}])
    _write(
        req / "automation" / "compile-report.yaml",
        {"schemaVersion": "case-compile-report.v1", "entries": [{"testcaseId": "TC-9000", "status": "compiled", "output": "automation/case-1.yaml"}]},
    )
    _write(
        req / "coverage" / "COV-900.yaml",
        {"schemaVersion": "testassets.v1", "id": "COV-900", "results": [{"testcaseId": "TC-9000", "caseName": "用例", "runId": "r1", "status": "passed"}]},
    )

    coverage = risk.coverage_metrics(req)

    assert coverage["metrics"]["automatedCoverage"] == 0.5
    assert coverage["metrics"]["executedCoverage"] == 0.5


def test_uncomputable_metrics_are_none_with_a_reason(tmp_path):
    """算不出来就说算不出来，不要给 0 让人误以为"测过了"。"""
    coverage = risk.coverage_metrics(_make_req(tmp_path))

    assert "acceptanceCoverage" not in coverage["metrics"]
    assert "derivedFrom" in coverage["unavailable"]["acceptanceCoverage"]
    assert "branchCoverage" in coverage["unavailable"]


def test_criterion_is_documented_so_coverage_is_not_over_claimed(tmp_path):
    coverage = risk.coverage_metrics(_make_req(tmp_path))

    assert "文本级弱判据" in coverage["criterion"]


# ── 20% 基线：新建，且不能互相抵消 ────────────────────────────────────────────


def test_low_negative_boundary_ratio_is_reported(tmp_path):
    req = _make_req(tmp_path, tcs=[{"type": "functional"}] * 10)

    kinds = {item["kind"] for item in risk.evaluate(req)["advisories"]}

    assert "negative_boundary_low" in kinds


def test_high_ratio_does_not_offset_uncovered_high_risk(tmp_path):
    """核心要求：负向/边界比例再高，也不能把高风险缺口掩盖掉。"""
    req = _make_req(
        tmp_path,
        fields=[{"name": "赔偿金额", "type": "money", "required": False}],
        tcs=[{"type": "negative"}, {"type": "boundary"}, {"type": "negative"}, {"type": "boundary"}],
    )

    result = risk.evaluate(req)
    kinds = {item["kind"] for item in result["advisories"]}

    assert result["metrics"]["negativeBoundaryRatio"] == 1.0
    assert result["highRisk"]["uncovered"], "用例完全没提到赔偿金额，必须报为未覆盖"
    assert "high_risk_uncovered" in kinds


def test_covered_high_risk_signal_is_not_reported_as_gap(tmp_path):
    req = _make_req(
        tmp_path,
        fields=[{"name": "赔偿金额", "type": "money", "required": False}],
        tcs=[{"type": "negative", "title": "校验赔偿金额展示", "expectedResult": "赔偿金额正确"}],
    )

    result = risk.evaluate(req)

    assert result["highRisk"]["total"] == 1
    assert result["highRisk"]["covered"] == 1
    assert "high_risk_uncovered" not in {item["kind"] for item in result["advisories"]}


# ── 人工豁免 ──────────────────────────────────────────────────────────────────


def test_exemptions_are_recorded_with_approver(tmp_path):
    req = _make_req(
        tmp_path,
        tcs=[
            {
                "type": "negative",
                "automationException": {
                    "status": "exempted",
                    "reason": "依赖短信到达，无法稳定自动化",
                    "approvedBy": "张三",
                    "approvedAt": "2026-09-12",
                },
            }
        ],
    )

    exceptions = risk.automation_exceptions(req)

    assert exceptions["exempted"][0]["testcaseId"] == "TC-9000"
    assert exceptions["missingApprover"] == []


def test_exemption_without_approver_is_flagged(tmp_path):
    """豁免没有审批人和时间就无法审计。"""
    req = _make_req(
        tmp_path,
        tcs=[{"type": "negative", "automationException": {"status": "exempted", "reason": "不想做"}}],
    )

    result = risk.evaluate(req)

    assert result["exceptions"]["missingApprover"] == ["TC-9000"]
    assert "exception_missing_approver" in {item["kind"] for item in result["advisories"]}


def test_exemption_does_not_hide_the_risk(tmp_path):
    req = _make_req(
        tmp_path,
        fields=[{"name": "赔偿金额", "type": "money", "required": False}],
        tcs=[
            {
                "type": "negative",
                "automationException": {"status": "exempted", "reason": "暂不自动化", "approvedBy": "张三", "approvedAt": "2026-09-12"},
            }
        ],
    )

    result = risk.evaluate(req)
    kinds = {item["kind"] for item in result["advisories"]}

    assert "high_risk_uncovered" in kinds
    assert "exemption_does_not_hide_risk" in kinds


# ── 默认不阻断 ────────────────────────────────────────────────────────────────


def test_risk_evaluation_never_blocks(tmp_path):
    """计划第 8 步要求"现有 PRD 门禁行为不被改变"，所以风险只出提示项。"""
    req = _make_req(tmp_path, fields=[{"name": "赔偿金额", "type": "money", "required": False}], tcs=[{"type": "functional"}])

    result = risk.evaluate(req)

    assert "issues" not in result
    assert "blocking" not in result
    assert result["advisories"], "该报的问题仍要报出来"


def test_risk_module_does_not_import_the_gate():
    """风险模块与门禁解耦：一旦互相导入，口径就会开始漂移。

    用 AST 检查**导入**而不是文本匹配——文档里提到 `prd_gate.py` 是正常的
    （要说明"为什么不改它"），文本匹配会把说明文字误判成导入。
    """
    tree = ast.parse((PROJECT_ROOT / "app" / "workflow" / "compat" / "risk.py").read_text(encoding="utf-8"))

    imported: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported.add(node.module)

    assert not [name for name in imported if "prd_gate" in name]
    assert not [name for name in imported if name.startswith("workflow.orchestrator")]


# ── schema ────────────────────────────────────────────────────────────────────


def test_assets_without_risk_still_validate(tmp_path):
    req = _make_req(tmp_path)

    ok, messages = _validate(req / "requirement" / "REQ-900-订单.yaml")

    assert ok, messages


def test_declared_risk_is_accepted_by_the_schema(tmp_path):
    req = _make_req(tmp_path)
    path = req / "requirement" / "REQ-900-订单.yaml"
    payload = yaml.safe_load(path.read_text(encoding="utf-8"))
    payload["risk"] = {
        "businessImpact": "high",
        "failureProbability": "medium",
        "changeSensitivity": "high",
        "dataSensitivity": "low",
        "score": 8,
        "rationale": ["涉及订单状态变更"],
    }
    _write(path, payload)

    ok, messages = _validate(path)

    assert ok, messages


def test_bogus_risk_level_is_rejected_by_the_schema(tmp_path):
    req = _make_req(tmp_path)
    path = req / "requirement" / "REQ-900-订单.yaml"
    payload = yaml.safe_load(path.read_text(encoding="utf-8"))
    payload["risk"] = {"businessImpact": "critical"}
    _write(path, payload)

    ok, _ = _validate(path)

    assert ok is False


def test_automation_exception_is_validated(tmp_path):
    req = _make_req(tmp_path, tcs=[{"automationException": {"status": "exempted", "reason": "依赖短信"}}])

    ok, messages = _validate(req / "testcases" / "TC-9000.yaml")

    assert ok, messages


def test_exemption_status_must_be_exempted(tmp_path):
    """枚举只留一个值：豁免必须是显式声明，不能填个 "no" 就算数。"""
    req = _make_req(tmp_path, tcs=[{"automationException": {"status": "no", "reason": "不想做"}}])

    ok, _ = _validate(req / "testcases" / "TC-9000.yaml")

    assert ok is False


# ── 真实资产（缺目录时跳过，保证干净 checkout 可跑）────────────────────────────


@pytest.mark.skipif(not REAL_REQ.is_dir(), reason="真实需求资产不在本机（被 .gitignore 排除）")
def test_real_assets_produce_signals_not_dead_code():
    """信号必须在真实字段上真的触发，否则整模块就是死代码。"""
    kinds = {signal["kind"] for signal in risk.extract_signals(REAL_REQ)}

    assert {"money", "order_state", "pending_confirmation"} <= kinds


@pytest.mark.skipif(not REAL_REQ.is_dir(), reason="真实需求资产不在本机")
def test_permission_signals_are_absent_on_real_assets():
    """权限/角色/越权在真实资产里不存在——匹配器保留，但绝不能靠编造命中。"""
    kinds = {signal["kind"] for signal in risk.extract_signals(REAL_REQ)}

    assert "permission" not in kinds


@pytest.mark.skipif(not REAL_REQ_IMPACT.is_dir(), reason="真实 IMP/REV 产物不在本机")
def test_real_impact_high_risks_are_detected():
    kinds = {signal["kind"] for signal in risk.extract_signals(REAL_REQ_IMPACT)}

    assert "impact_high_risk" in kinds
    assert "review_high_risk" in kinds


@pytest.mark.skipif(not REAL_REQ.is_dir(), reason="真实需求资产不在本机")
def test_asset_enumeration_matches_the_gate():
    """与 `prd_gate.py` 的目录约定必须一致；两处各有一份实现，所以要让分叉可被测出来。"""
    gate = _load("risk_prd_gate", PROJECT_ROOT / "app" / "prd_analysis" / "prd_gate.py")

    mine = {str(payload.get("id")) for _path, payload in risk.iter_requirement_assets(REAL_REQ)}
    theirs = {str(asset["id"]) for asset in gate.collect_requirement_inputs(REAL_REQ)["assets"]}

    assert mine == theirs
