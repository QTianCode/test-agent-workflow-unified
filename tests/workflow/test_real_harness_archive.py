"""在**真实 Harness 归档**上验证归因与 COV 转换。

为什么单列一个文件：此前归因只用"真实**形状**的 fixture"测过，从没在真报告上跑过。
形状对不代表映射对——`ATTRIBUTION_BY_CODE` 镜像是否真的和 harness 一致，只有拿真归档比对
才能回答。这里的关键断言是：**本地算出的归因必须等于 harness 自己写在报告里的归因**。

归档位于外部仓库，不在本仓库内，因此缺目录时整文件跳过（与 REQ-0xx 真实资产测试同一策略）。
可用环境变量 `UI_AUTO_AGENT_REPORTS` 覆盖归档根。
"""

from __future__ import annotations

import importlib.util
import json
import os
from pathlib import Path

import pytest
import yaml

from app.workflow.compat import attribution as attr

PROJECT_ROOT = Path(__file__).resolve().parents[2]
REPORTS_ROOT = Path(os.environ.get("UI_AUTO_AGENT_REPORTS", "D:/ui-auto-agent/reports"))


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _archives() -> list[Path]:
    """所有 run-archive.v2 归档目录（一个归档 = 一次请求运行）。"""
    if not REPORTS_ROOT.is_dir():
        return []
    found: list[Path] = []
    for manifest_path in sorted(REPORTS_ROOT.glob("*/*/manifest.json")):
        try:
            payload = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(payload, dict) and payload.get("schemaVersion") == "run-archive.v2":
            found.append(manifest_path.parent)
    return found


ARCHIVES = _archives()
FAILED_ARCHIVES = [
    path
    for path in ARCHIVES
    if isinstance(json.loads((path / "manifest.json").read_text(encoding="utf-8")), dict)
    and json.loads((path / "manifest.json").read_text(encoding="utf-8")).get("status") == "failed"
]

pytestmark = pytest.mark.skipif(
    not ARCHIVES, reason=f"未找到真实 Harness 归档（{REPORTS_ROOT}），跳过真实数据校验"
)


def test_the_validation_actually_reads_real_archives():
    """防止这条测试变成"零归档也通过"的假绿灯。"""
    assert ARCHIVES, "应至少读到一个真实归档"
    assert FAILED_ARCHIVES, "应至少有一个失败归档可用于归因校验"


@pytest.mark.parametrize("archive", FAILED_ARCHIVES, ids=[path.name for path in FAILED_ARCHIVES])
def test_local_attribution_agrees_with_the_harness_on_real_data(archive: Path):
    """**核心断言**：镜像映射在真实报告上必须与 harness 的结论一致。

    不一致说明 `ATTRIBUTION_BY_CODE` 已经落后于外部契约——那会让同一份失败在
    两个报告里说成两件事，用户无从判断该信哪个。
    """
    harness_analysis = json.loads((archive / "evidence" / "analysis.json").read_text(encoding="utf-8"))

    entry = attr.cov_entry_from_archive(archive, testcase_id="TC-9001")

    assert entry["status"] == "failed"
    assert entry["attribution"] == harness_analysis["attribution"], (
        f"{archive.name}: 本地算出 {entry['attribution']}，"
        f"harness 报告写的是 {harness_analysis['attribution']}"
    )
    # 一致时来源必须是 harness：说明我们采信了权威结论，而不是碰巧算对
    assert entry["error"]["attributionSource"] == "harness"


@pytest.mark.parametrize("archive", FAILED_ARCHIVES, ids=[path.name for path in FAILED_ARCHIVES])
def test_failed_step_mirrors_the_analysis_when_there_is_one(archive: Path):
    """有失败步骤时，步骤信息必须与 `analysis.json` 逐字段一致。

    **注意**：`attribution: harness` 的归档**没有** `failedStep`——harness 级故障
    发生在步骤之外（驱动/会话层），此时"断在哪一步"这个问题本身不成立。
    这是 fixture 覆盖不到的真实形态，所以断言必须允许它缺席，而不是硬要求一定有。
    """
    harness_analysis = json.loads((archive / "evidence" / "analysis.json").read_text(encoding="utf-8"))

    entry = attr.cov_entry_from_archive(archive, testcase_id="TC-9001")

    expected = harness_analysis.get("failedStep")
    if expected is None:
        assert "failedStep" not in entry, "harness 没给失败步骤时，我们也不该编一个"
        return
    assert entry["failedStep"]["code"] == expected["code"]
    assert entry["failedStep"]["title"] == expected["title"]


def test_harness_level_failure_has_no_failed_step_but_keeps_the_attribution():
    """钉住真实形态：harness 归因 + 无失败步骤，仍要能定性、且来源是 harness。"""
    archives = [
        path
        for path in FAILED_ARCHIVES
        if json.loads((path / "evidence" / "analysis.json").read_text(encoding="utf-8")).get("attribution")
        == "harness"
    ]
    if not archives:
        pytest.skip("本机归档里没有 harness 归因的样本")

    entry = attr.cov_entry_from_archive(archives[0], testcase_id="TC-9001")

    assert entry["attribution"] == "harness"
    assert "failedStep" not in entry
    assert entry["error"]["attributionSource"] == "harness"


def test_real_sample_covers_multiple_attribution_classes():
    """样本广度要可见：只覆盖一类归因的"通过"说明不了镜像对不对。"""
    seen = set()
    for archive in FAILED_ARCHIVES:
        analysis = json.loads((archive / "evidence" / "analysis.json").read_text(encoding="utf-8"))
        if analysis.get("attribution"):
            seen.add(analysis["attribution"])

    assert len(seen) >= 3, f"真实样本归因类别过少（{sorted(seen)}），校验说服力不足"
    assert seen <= set(attr.ATTRIBUTIONS), f"出现未登记的归因：{sorted(seen - set(attr.ATTRIBUTIONS))}"


@pytest.mark.parametrize("archive", FAILED_ARCHIVES, ids=[path.name for path in FAILED_ARCHIVES])
def test_failed_results_carry_evidence_when_the_report_has_it(archive: Path):
    """报告里带证据时，转换结果也必须带——否则排障就得回去翻原始报告。"""
    entry = attr.cov_entry_from_archive(archive, testcase_id="TC-9001")

    if "failedStep" not in entry:
        pytest.skip("harness 级故障没有失败步骤，通常也没有步骤级证据")

    assert entry.get("evidence"), "有失败步骤就该有证据引用"


def test_real_archive_has_no_sensitive_leak():
    """harness 已做脱敏与 secret 扫描，我们这侧不能再把明文带进 COV。

    真实报告的 `inputs.phone` 是**明文**（只有 password 是 `***REDACTED***`），
    所以这条断言针对的是"我们会不会原样透传 inputs"。
    """
    archive = FAILED_ARCHIVES[0]
    manifest = json.loads((archive / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["secretScan"]["status"] == "clean", "harness 侧应当已完成 secret 扫描"

    report_artifact = next(
        artifact
        for artifact in manifest["artifacts"]
        if (artifact.get("metadata") or {}).get("kind") == "flow-report"
    )
    raw_report = json.loads((archive / report_artifact["path"]).read_text(encoding="utf-8"))
    phone = str((raw_report.get("inputs") or {}).get("phone") or "")
    assert phone, "样本归档应含明文手机号，否则这条断言没有意义"

    dumped = json.dumps(attr.cov_entry_from_archive(archive, testcase_id="TC-9001"), ensure_ascii=False)

    assert phone not in dumped
    assert "inputs" not in dumped


def test_retry_record_matches_the_real_attempts():
    """真实归档里有 attempts 时必须落成重试记录，且次数语义正确。"""
    archive = FAILED_ARCHIVES[0]
    manifest = json.loads((archive / "manifest.json").read_text(encoding="utf-8"))
    report_artifact = next(
        artifact
        for artifact in manifest["artifacts"]
        if (artifact.get("metadata") or {}).get("kind") == "flow-report"
    )
    raw_report = json.loads((archive / report_artifact["path"]).read_text(encoding="utf-8"))
    failed_step = next(step for step in raw_report["steps"] if step["status"] == "failed")
    attempts = failed_step.get("attempts") or []

    entry = attr.cov_entry_from_archive(archive, testcase_id="TC-9001")

    if attempts:
        assert entry["retry"]["failedAttempts"] == len(attempts)
        assert entry["retry"]["attemptCount"] == len(attempts) + 1
        assert entry["retry"]["owner"] == "harness"
    else:
        assert "retry" not in entry


def test_converted_entry_is_a_valid_cov_asset(tmp_path: Path):
    """转换产物必须能直接写进 COV 并通过 schema——否则"回写覆盖矩阵"只是说法。"""
    archive = FAILED_ARCHIVES[0]

    entry = attr.cov_entry_from_archive(archive, testcase_id="TC-9001")
    path = tmp_path / "COV-900.yaml"
    path.write_text(
        yaml.safe_dump(
            {"schemaVersion": "testassets.v1", "id": "COV-900", "results": [entry]},
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )

    ok, messages = _load("archive_validate", PROJECT_ROOT / "validate.py").validate_asset(path, ascii_mode=True)

    assert ok, messages


def test_converted_entry_renders_in_the_delivery_report(tmp_path: Path):
    """端到端：真实归档 → COV → DELIVERY.md 的失败归因章节。"""
    from app.workflow.compat import report

    req = tmp_path / "REQ-900"
    (req / "coverage").mkdir(parents=True)
    (req / "manifest.yaml").write_text(
        yaml.safe_dump(
            {"schemaVersion": "testassets.v1", "reqId": "REQ-900", "title": "真实归档验证"},
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )
    entries = [attr.cov_entry_from_archive(path, testcase_id="TC-9001") for path in FAILED_ARCHIVES]
    (req / "coverage" / "COV-900.yaml").write_text(
        yaml.safe_dump(
            {"schemaVersion": "testassets.v1", "id": "COV-900", "results": entries},
            allow_unicode=True,
            sort_keys=False,
        ),
        encoding="utf-8",
    )

    report.write_report(req)
    text = (req / "DELIVERY.md").read_text(encoding="utf-8")

    assert "### 失败归因" in text
    assert "定位失效（`locator`）" in text
    assert "改自动化用例" in text
