"""风险驱动覆盖：把"有 TC"和"已验证"区分开。

三条设计约束：

1. **不改动 `prd_gate.py` 的门禁行为**。计划 Task 8 第 8 步明确要求"现有 PRD 门禁行为不被改变"，
   因此本模块是**独立的评估器**：产出风险画像与覆盖指标供报告展示，
   默认只以 ``advisories`` 形式提示，不新增阻断项。
2. **每个指标都要能说出判据**。覆盖率的分子分母、信号来源、匹配方式全部落盘；
   算不出来的指标返回 ``None`` 并写明缺什么，而不是给个 0 让人误以为"测过了"。
3. **只从真实存在的结构化字段提取信号**。已核实过真实资产的落点（2026-09-12）：
   金额/状态/赔偿在资产的 ``fields[]``，冲突在 REQ 资产的 ``conflicts[]`` 或 manifest 的
   ``fidelity.conflicts``，待确认在 manifest 的 ``fidelity.assets.*.pendingConfirmation``，
   关键图片在 ``source.images``/``source.image``，IMP 高风险在 ``impact/*.yaml`` 的
   ``risks[].level == "high"``。**权限/角色/越权与"资损"在真实资产中不存在**，
   匹配器仍然保留（换一批需求可能就有），但不会在现有资产上产出任何信号。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Iterable

import yaml

RISK_LEVELS: tuple[str, ...] = ("low", "medium", "high")
RISK_LEVEL_SCORE: dict[str, int] = {"low": 1, "medium": 2, "high": 3}
RISK_DIMENSIONS: tuple[str, ...] = (
    "businessImpact",
    "failureProbability",
    "changeSensitivity",
    "dataSensitivity",
)
# 缺省档位取 medium 而不是 low：未声明 ≠ 没风险，默认为低会把风险悄悄抹平。
DEFAULT_LEVEL = "medium"
MIN_SCORE = 1
MAX_SCORE = 3 * len(RISK_DIMENSIONS)  # 12
# 分数分档（本仓库自定口径——外部契约里没有风险评分，所以必须写清依据）
BAND_THRESHOLDS: tuple[tuple[str, int], ...] = (("high", 9), ("medium", 7))

# 负向 + 边界用例占比下限。**注意**：计划称"原有 20% 基线"，
# 但核实后 `prd_gate.py` 里并不存在这条规则（它从不读 testcases），
# 所以这是**新建**的下限，不是"保留"。作为 advisory 提示，不阻断。
NEGATIVE_BOUNDARY_MIN_RATIO = 0.20

NEGATIVE_BOUNDARY_TYPES: tuple[str, ...] = ("negative", "boundary")

# ── 信号：关键词 → 风险来源（全部对应真实存在的字段）──────────────────────────
MONEY_NAME_PATTERN: tuple[str, ...] = ("金额", "租金", "退款", "赔偿", "违约金", "比例", "费用", "价格")
STATE_NAME_PATTERN: tuple[str, ...] = ("状态", "流转")
PERMISSION_PATTERN: tuple[str, ...] = ("权限", "角色", "越权", "鉴权")
HIGH_RISK_LEVEL = "high"

SIGNAL_KIND_LABELS: dict[str, str] = {
    "money": "金额/赔付相关",
    "order_state": "订单状态流转",
    "permission": "权限/越权",
    "conflict_open": "未决规则冲突",
    "pending_confirmation": "待确认项",
    "key_image": "关键设计图引用",
    "impact_high_risk": "代码变更高风险项",
    "review_high_risk": "评审高风险发现",
    "history_failure": "历史执行失败",
}


# ── 评分 ──────────────────────────────────────────────────────────────────────
def level_score(level: Any) -> int:
    """档位转分值；未知档位按缺省档位计，不抛异常也不当成 0。"""
    if isinstance(level, str) and level in RISK_LEVEL_SCORE:
        return RISK_LEVEL_SCORE[level]
    return RISK_LEVEL_SCORE[DEFAULT_LEVEL]


def risk_band(score: int) -> str:
    """**四维风险画像**的分档（分数范围 4–12）。

    只用于 :func:`compute_score` 的产物。**不要**拿它判断单个风险信号的档位——
    单个信号只有一个维度（分数 1–3），套 4–12 的分档会被一律判成 ``low``，
    于是"高风险的金额/赔付信号"根本进不了高风险统计。信号的档位看它自己的 ``level``。
    """
    for name, threshold in BAND_THRESHOLDS:
        if score >= threshold:
            return name
    return "low"


def is_high_risk(signal: dict[str, Any]) -> bool:
    """风险信号是否属于高风险档。以信号自身 ``level`` 为准。"""
    return signal.get("level") == HIGH_RISK_LEVEL


def compute_score(risk: dict[str, Any] | None) -> dict[str, Any]:
    """把风险画像折算成分数。

    ``score`` 显式给出时**优先**（并标记 ``explicit``），否则按四个维度求和。
    缺失维度按 ``medium`` 计——不声明不等于没风险。

    计划示例里 ``businessImpact: high / failureProbability: medium /
    changeSensitivity: high / dataSensitivity: low`` 配 ``score: 8``，
    而四维求和是 9。二者不一致；本实现选择**可解释的求和**，
    显式 ``score`` 作为覆盖手段——一个说不清来历的分数无法审计。
    """
    risk = risk or {}
    dimensions = {
        name: risk.get(name) if isinstance(risk.get(name), str) else DEFAULT_LEVEL for name in RISK_DIMENSIONS
    }
    explicit = risk.get("score")
    if isinstance(explicit, int) and MIN_SCORE <= explicit <= MAX_SCORE:
        score = explicit
        is_explicit = True
    else:
        score = sum(level_score(dimensions[name]) for name in RISK_DIMENSIONS)
        is_explicit = False
    return {
        "score": score,
        "explicit": is_explicit,
        "band": risk_band(score),
        "dimensions": dimensions,
        "rationale": [item for item in (risk.get("rationale") or []) if isinstance(item, str) and item],
    }


# ── 只读采集 ──────────────────────────────────────────────────────────────────
def _load_yaml(path: Path) -> Any:
    try:
        return yaml.safe_load(path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError):
        return None


def _rel(path: Path, req_dir: Path) -> str:
    """信号来源一律用**相对需求目录**的路径。

    绝对路径会顺着 `sources` 写进 `DELIVERY.md`，报告立刻变成位置相关——
    换个目录内容就变，既不能 diff 也不能归档。
    """
    try:
        return path.relative_to(req_dir).as_posix()
    except ValueError:
        return path.as_posix()


def _iter_yaml(directory: Path) -> Iterable[tuple[Path, Any]]:
    if not directory.is_dir():
        return
    for path in sorted(directory.rglob("*.yaml")):
        payload = _load_yaml(path)
        if isinstance(payload, dict):
            yield path, payload


def iter_requirement_assets(req_dir: Path | str) -> list[tuple[Path, dict[str, Any]]]:
    """需求资产 = ``requirement/**`` 下 id 以 ``REQ-``/``UI-`` 开头的 YAML。

    这条目录约定与 ``1-prd-analysis/prd_gate.py`` 一致；两处各有一份实现，
    因此用测试断言两者在真实资产上枚举出的 id 完全相同——口径分叉必须能被测出来。
    """
    prefix = ("REQ-", "UI-")
    assets: list[tuple[Path, dict[str, Any]]] = []
    for path, payload in _iter_yaml(Path(req_dir) / "requirement"):
        asset_id = payload.get("id")
        if isinstance(asset_id, str) and asset_id.startswith(prefix):
            assets.append((path, payload))
    return assets


def collect_testcases(req_dir: Path | str) -> list[dict[str, Any]]:
    cases: list[dict[str, Any]] = []
    for path, payload in _iter_yaml(Path(req_dir) / "testcases"):
        case_id = payload.get("id")
        if isinstance(case_id, str) and case_id.startswith("TC-"):
            cases.append(
                {
                    "id": case_id,
                    "reqId": payload.get("reqId"),
                    "type": payload.get("type"),
                    "priority": payload.get("priority"),
                    "title": payload.get("title") or "",
                    "text": _case_text(payload),
                    "path": _rel(path, Path(req_dir)),
                    "automationException": payload.get("automationException"),
                    "risk": payload.get("risk"),
                }
            )
    return cases


def _case_text(payload: dict[str, Any]) -> str:
    """用例的可匹配文本：标题 + 前置条件 + 步骤 + 期望。用于**文本级**覆盖判据。"""
    parts = [str(payload.get("title") or ""), str(payload.get("expectedResult") or "")]
    for step in payload.get("steps") or []:
        if isinstance(step, dict):
            parts.extend(str(value) for value in step.values())
        elif isinstance(step, str):
            parts.append(step)
    for key in ("preconditions", "expected"):
        for item in payload.get(key) or []:
            parts.append(str(item))
    return " ".join(parts)


def collect_compiled_cases(req_dir: Path | str) -> set[str]:
    """已编译成 case 的 TC id。

    以编译报告为准（它是"TC → case"的权威映射），文件名只作兜底——
    靠文件名猜映射，改了命名规则就会静默失效。
    """
    req_dir = Path(req_dir)
    compiled: set[str] = set()
    report_path = req_dir / "automation" / "compile-report.yaml"
    payload = _load_yaml(report_path) if report_path.is_file() else None
    if isinstance(payload, dict):
        # 真实键是 `testcases`（编译报告的实际结构）；保留旧名兜底以防产品改名，
        # 但主路径必须对得上——曾经只找 entries/cases/results，主路径失效，
        # 只是靠下面的文件名兜底才碰巧算对，这种"碰巧"不能留在代码里。
        for key in ("testcases", "entries", "cases", "results"):
            for item in payload.get(key) or []:
                if isinstance(item, dict) and isinstance(item.get("testcaseId"), str):
                    compiled.add(item["testcaseId"])
    for path in sorted((req_dir / "automation").glob("*.yaml")):
        name = path.stem
        if name.startswith("case-"):
            compiled.add(name[5:].upper().replace("_", "-"))
    return compiled


def collect_executed(req_dir: Path | str) -> dict[str, str]:
    """TC id → 覆盖矩阵里的执行状态。"""
    executed: dict[str, str] = {}
    for _path, payload in _iter_yaml(Path(req_dir) / "coverage"):
        for item in payload.get("results") or []:
            if isinstance(item, dict) and isinstance(item.get("testcaseId"), str):
                executed[item["testcaseId"]] = str(item.get("status"))
    return executed


# ── 信号提取 ──────────────────────────────────────────────────────────────────
def _signal(kind: str, level: str, assets: list[str], keywords: list[str], sources: list[str], evidence: list[str]) -> dict[str, Any]:
    return {
        "kind": kind,
        "label": SIGNAL_KIND_LABELS.get(kind, kind),
        "level": level,
        "score": level_score(level),
        "assets": sorted(set(assets)),
        "keywords": sorted({word for word in keywords if word}),
        "sources": sorted(set(sources)),
        "evidence": [text for text in evidence if text][:3],
    }


def _dedupe(signals: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """同一类信号只留一条，来源与证据合并——重复信号会把风险覆盖率算歪。"""
    merged: dict[tuple[str, tuple[str, ...]], dict[str, Any]] = {}
    for signal in signals:
        key = (signal["kind"], tuple(signal["assets"]))
        if key not in merged:
            merged[key] = signal
            continue
        existing = merged[key]
        existing["sources"] = sorted(set(existing["sources"]) | set(signal["sources"]))
        existing["keywords"] = sorted(set(existing["keywords"]) | set(signal["keywords"]))
        existing["evidence"] = (existing["evidence"] + signal["evidence"])[:3]
        # 同类信号取更高的风险档，不取平均：风险不会因为出现两次而变小
        if signal["score"] > existing["score"]:
            existing["level"] = signal["level"]
            existing["score"] = signal["score"]
    return sorted(merged.values(), key=lambda item: (-item["score"], item["kind"], item["assets"]))


def extract_signals(req_dir: Path | str) -> list[dict[str, Any]]:
    """从结构化字段提取风险信号。"""
    req_dir = Path(req_dir)
    signals: list[dict[str, Any]] = []

    for path, payload in iter_requirement_assets(req_dir):
        asset_id = str(payload.get("id"))
        rel = _rel(path, req_dir)
        fields = payload.get("fields") or []
        money_keywords: list[str] = []
        state_keywords: list[str] = []
        permission_keywords: list[str] = []

        for field in fields:
            if not isinstance(field, dict):
                continue
            name = str(field.get("name") or "")
            field_type = str(field.get("type") or "")
            if field_type == "money" or any(word in name for word in MONEY_NAME_PATTERN):
                money_keywords.extend(word for word in MONEY_NAME_PATTERN if word in name)
                # 字段名本身比"金额""比例"这类通用词更具体，命中即说明用例确实覆盖到该字段；
                # 只留通用词会让覆盖判据过于宽松，把"没覆盖"误报成"已覆盖"。
                money_keywords.append(name)
            if any(word in name for word in STATE_NAME_PATTERN):
                state_keywords.append(name)
            if any(word in name for word in PERMISSION_PATTERN):
                permission_keywords.append(name)

        if money_keywords:
            signals.append(
                _signal("money", "high", [asset_id], money_keywords, [rel], [f"字段涉及金额/赔付：{name}" for name in money_keywords[:2]])
            )
        if state_keywords:
            signals.append(
                _signal("order_state", "medium", [asset_id], ["状态"], [rel], [f"状态字段：{state_keywords[0]}"])
            )
        if permission_keywords:
            signals.append(
                _signal("permission", "high", [asset_id], permission_keywords, [rel], permission_keywords[:2])
            )

        # 未决冲突：REQ 资产内联；manifest 上的对象形式在下方统一处理
        for conflict in payload.get("conflicts") or []:
            if not isinstance(conflict, dict) or conflict.get("status") == "resolved":
                continue
            text = str((conflict.get("left") or {}).get("text") or "")
            signals.append(
                _signal(
                    "conflict_open",
                    "high",
                    [asset_id, *(conflict.get("impactAssets") or [])],
                    [str(conflict.get("kind") or ""), *(text.split()[:2])],
                    [f"{rel}#{conflict.get('conflictId')}"],
                    [f"{conflict.get('conflictId')}（{conflict.get('status')}）"],
                )
            )

        source = payload.get("source") if isinstance(payload.get("source"), dict) else {}
        images = source.get("images") or ([source["image"]] if source.get("image") else [])
        if images:
            signals.append(
                _signal("key_image", "low", [asset_id], ["原型", "设计稿"], [rel], [f"引用设计图 {len(images)} 张"])
            )

    signals.extend(_manifest_signals(req_dir))
    signals.extend(_impact_signals(req_dir))
    signals.extend(_review_signals(req_dir))
    signals.extend(_history_signals(req_dir))
    return _dedupe(signals)


def _manifest_signals(req_dir: Path) -> list[dict[str, Any]]:
    payload = _load_yaml(req_dir / "manifest.yaml")
    fidelity = payload.get("fidelity") if isinstance(payload, dict) and isinstance(payload.get("fidelity"), dict) else {}
    signals: list[dict[str, Any]] = []

    for conflict in fidelity.get("conflicts") or []:
        if not isinstance(conflict, dict) or conflict.get("status") == "resolved":
            continue
        conflict_id = conflict.get("conflictId") or conflict.get("id")
        signals.append(
            _signal(
                "conflict_open",
                "high",
                [str(item) for item in conflict.get("impactAssets") or []],
                [str(conflict.get("kind") or "")],
                [f"manifest.yaml#fidelity.conflicts/{conflict_id}"],
                [f"{conflict_id}（{conflict.get('status')}）"],
            )
        )

    assets = fidelity.get("assets") if isinstance(fidelity.get("assets"), dict) else {}
    for name, entry in assets.items():
        if not isinstance(entry, dict):
            continue
        pending = entry.get("pendingConfirmation")
        if pending:
            signals.append(
                _signal(
                    "pending_confirmation",
                    "medium",
                    [],
                    [str(item) for item in pending],
                    [f"manifest.yaml#fidelity.assets.{name}.pendingConfirmation"],
                    [f"{len(pending)} 项待确认"],
                )
            )
    return signals


def _impact_signals(req_dir: Path) -> list[dict[str, Any]]:
    signals: list[dict[str, Any]] = []
    for path, payload in _iter_yaml(req_dir / "impact"):
        asset_id = str(payload.get("id") or path.stem)
        for risk in payload.get("risks") or []:
            if isinstance(risk, dict) and risk.get("level") == HIGH_RISK_LEVEL:
                signals.append(
                    _signal(
                        "impact_high_risk",
                        "high",
                        [asset_id],
                        [str(risk.get("risk") or "")[:24]],
                        [_rel(path, req_dir)],
                        [str(risk.get("risk") or "")[:80]],
                    )
                )
    return signals


def _review_signals(req_dir: Path) -> list[dict[str, Any]]:
    signals: list[dict[str, Any]] = []
    for path, payload in _iter_yaml(req_dir / "review"):
        asset_id = str(payload.get("id") or path.stem)
        for finding in payload.get("findings") or []:
            if not isinstance(finding, dict):
                continue
            high = [item for item in finding.get("issues") or [] if isinstance(item, dict) and item.get("severity") == "high"]
            if high or finding.get("verdict") == "risk":
                signals.append(
                    _signal(
                        "review_high_risk",
                        "high",
                        [asset_id],
                        [str(finding.get("title") or "")[:24]],
                        [_rel(path, req_dir)],
                        [str(item.get("description") or "")[:80] for item in high] or ["评审判定为风险"],
                    )
                )
    return signals


def _history_signals(req_dir: Path) -> list[dict[str, Any]]:
    """历史执行失败也是风险信号：反复失败的场景就是高风险场景。"""
    signals: list[dict[str, Any]] = []
    for path, payload in _iter_yaml(req_dir / "coverage"):
        for item in payload.get("results") or []:
            if not isinstance(item, dict) or item.get("status") == "passed":
                continue
            signals.append(
                _signal(
                    "history_failure",
                    "high",
                    [str(item.get("testcaseId") or "")],
                    [str(item.get("caseName") or "")[:24]],
                    [_rel(path, req_dir)],
                    [f"{item.get('testcaseId')} {item.get('status')}（归因 {item.get('attribution') or '未分类'}）"],
                )
            )
    return signals


# ── 覆盖指标 ──────────────────────────────────────────────────────────────────
def _ratio(numerator: int, denominator: int) -> float:
    return round(numerator / denominator, 4) if denominator else 0.0


def _covered(signal: dict[str, Any], cases: list[dict[str, Any]]) -> bool:
    """高风险信号"被覆盖"的判据。

    **文本级**判据：存在用例，其 ``reqId`` 落在该信号的资产集合内（信号无资产时不做此限），
    且用例文本包含信号的任一关键词。

    它是弱判据——可能漏判（同义表述匹配不上），所以报告里必须标注判据，
    不能因为这里返回 True 就宣称"已验证"。
    """
    keywords = signal.get("keywords") or []
    assets = set(signal.get("assets") or [])
    if not keywords:
        return False
    for case in cases:
        if assets and case.get("reqId") not in assets and str(case.get("reqId")) not in assets:
            continue
        text = str(case.get("text") or "")
        if any(word and word in text for word in keywords):
            return True
    return False


def coverage_metrics(req_dir: Path | str) -> dict[str, Any]:
    """7 项覆盖指标。算不出来的返回 ``None`` 并说明缺什么。"""
    req_dir = Path(req_dir)
    assets = iter_requirement_assets(req_dir)
    cases = collect_testcases(req_dir)
    compiled = collect_compiled_cases(req_dir)
    executed = collect_executed(req_dir)
    signals = extract_signals(req_dir)

    req_assets = [str(payload.get("id")) for _path, payload in assets if str(payload.get("id")).startswith("REQ-")]
    covered_reqs = {str(case.get("reqId")) for case in cases if case.get("reqId")}
    total = len(cases)
    negative_boundary = sum(1 for case in cases if case.get("type") in NEGATIVE_BOUNDARY_TYPES)
    automated = sum(1 for case in cases if case.get("id") in compiled)
    ran = sum(1 for case in cases if case.get("id") in executed)

    high_signals = [signal for signal in signals if is_high_risk(signal)]
    high_covered = [signal for signal in high_signals if _covered(signal, cases)]

    metrics: dict[str, Any] = {
        "requirementCoverage": _ratio(len(set(req_assets) & covered_reqs), len(req_assets)),
        "highRiskCoverage": _ratio(len(high_covered), len(high_signals)),
        "negativeBoundaryRatio": _ratio(negative_boundary, total),
        "automatedCoverage": _ratio(automated, total),
        "executedCoverage": _ratio(ran, total),
    }
    unavailable = {
        "acceptanceCoverage": "真实 TC 没有 derivedFrom 字段，无法把用例映射回 acceptance 条目",
        "branchCoverage": "用例与分支之间没有结构化关联字段，无法判定分支是否被覆盖",
    }
    return {
        "metrics": metrics,
        "unavailable": unavailable,
        "counts": {
            "assets": len(assets),
            "requirementAssets": len(req_assets),
            "testcases": total,
            "negativeBoundary": negative_boundary,
            "automated": automated,
            "executed": ran,
            "highRiskSignals": len(high_signals),
            "highRiskCovered": len(high_covered),
        },
        "criterion": (
            "需求覆盖=有 TC 的 REQ 资产占比；高风险覆盖=高风险信号中「存在用例，其 reqId 命中该信号资产且"
            "用例文本含信号关键词」的占比（**文本级弱判据，可能漏判**）；"
            "已自动化覆盖=已编译出 case 的 TC 占比；已执行覆盖=出现在 COV 里的 TC 占比"
        ),
    }


def automation_exceptions(req_dir: Path | str) -> dict[str, Any]:
    """人工豁免：高风险未自动化必须有理由、审批人和时间。"""
    exempted: list[dict[str, Any]] = []
    missing_approver: list[str] = []
    for case in collect_testcases(req_dir):
        exception = case.get("automationException")
        if not isinstance(exception, dict) or exception.get("status") != "exempted":
            continue
        record = {
            "testcaseId": case["id"],
            "reason": exception.get("reason"),
            "approvedBy": exception.get("approvedBy"),
            "approvedAt": exception.get("approvedAt"),
        }
        exempted.append(record)
        if not (exception.get("approvedBy") and exception.get("approvedAt")):
            missing_approver.append(str(case["id"]))
    return {"exempted": exempted, "missingApprover": missing_approver}


# ── 汇总 ──────────────────────────────────────────────────────────────────────
def explicit_risks(req_dir: Path | str) -> list[dict[str, Any]]:
    """显式声明在资产上的风险画像（有就采信，没有就由信号推导）。"""
    declared: list[dict[str, Any]] = []
    for path, payload in iter_requirement_assets(req_dir):
        if isinstance(payload.get("risk"), dict):
            scored = compute_score(payload["risk"])
            declared.append({"assetId": payload.get("id"), "source": _rel(path, req_dir), **scored})
    return declared


def evaluate(req_dir: Path | str) -> dict[str, Any]:
    """风险画像 + 覆盖指标 + 豁免 + 提示项。**默认不阻断**（见模块文档第 1 条）。"""
    req_dir = Path(req_dir)
    signals = extract_signals(req_dir)
    coverage = coverage_metrics(req_dir)
    exceptions = automation_exceptions(req_dir)
    declared = explicit_risks(req_dir)

    exempted_ids = {record["testcaseId"] for record in exceptions["exempted"]}
    cases = collect_testcases(req_dir)
    high = [signal for signal in signals if is_high_risk(signal)]
    uncovered = [signal for signal in high if not _covered(signal, cases)]

    advisories: list[dict[str, Any]] = []
    ratio = coverage["metrics"]["negativeBoundaryRatio"]
    if coverage["counts"]["testcases"] and ratio < NEGATIVE_BOUNDARY_MIN_RATIO:
        advisories.append(
            {
                "kind": "negative_boundary_low",
                "message": (
                    f"负向+边界用例占比 {ratio:.1%}，低于下限 {NEGATIVE_BOUNDARY_MIN_RATIO:.0%}"
                ),
                "items": [],
            }
        )
    if uncovered:
        # 与上面的比例**独立**：高覆盖率不能靠堆正向用例把高风险缺口抵消掉
        advisories.append(
            {
                "kind": "high_risk_uncovered",
                "message": (
                    f"{len(uncovered)} 个高风险信号没有对应用例覆盖"
                    "（该提示不受负向/边界比例影响，高比例不能抵消高风险缺口）"
                ),
                "items": [
                    f"{signal['kind']}（{signal['label']}）来自 {'、'.join(signal['sources'])}"
                    for signal in uncovered
                ],
            }
        )
    if exceptions["missingApprover"]:
        advisories.append(
            {
                "kind": "exception_missing_approver",
                "message": "以下用例声明了自动化豁免，但缺少审批人或时间（无法审计）",
                "items": list(exceptions["missingApprover"]),
            }
        )
    if exempted_ids and uncovered:
        advisories.append(
            {
                "kind": "exemption_does_not_hide_risk",
                "message": "豁免只说明「有意不自动化」，不等于风险消失；上方高风险缺口仍然存在",
                "items": sorted(exempted_ids),
            }
        )

    return {
        "reqDir": str(req_dir).replace("\\", "/"),
        "signals": signals,
        "highRisk": {
            "total": len(high),
            "covered": len(high) - len(uncovered),
            "uncovered": [
                {"kind": signal["kind"], "label": signal["label"], "sources": signal["sources"], "assets": signal["assets"]}
                for signal in uncovered
            ],
        },
        "declaredRisk": declared,
        "exceptions": exceptions,
        "advisories": advisories,
        **coverage,
    }


__all__ = [
    "BAND_THRESHOLDS",
    "DEFAULT_LEVEL",
    "MAX_SCORE",
    "MIN_SCORE",
    "NEGATIVE_BOUNDARY_MIN_RATIO",
    "NEGATIVE_BOUNDARY_TYPES",
    "RISK_DIMENSIONS",
    "RISK_LEVELS",
    "RISK_LEVEL_SCORE",
    "SIGNAL_KIND_LABELS",
    "automation_exceptions",
    "collect_compiled_cases",
    "collect_executed",
    "collect_testcases",
    "compute_score",
    "coverage_metrics",
    "evaluate",
    "explicit_risks",
    "extract_signals",
    "is_high_risk",
    "iter_requirement_assets",
    "level_score",
    "risk_band",
]
