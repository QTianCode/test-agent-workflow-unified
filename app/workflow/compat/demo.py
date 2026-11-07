"""离线 Demo：不联网、不启动浏览器、不需要 API Key 也能验证整条链路。

用途是给新用户一个**可证伪的成功信号**：跑完就知道"项目装好了、资产链路通了"，
并且能立刻看到 REQ/UI/TC/case/COV/DELIVERY 长什么样。不配置任何外部能力也能跑。

三条硬约束：

1. **绝不联网**：不发起任何 HTTP 请求（测试会拦截 socket 来证明这一点）；
2. **绝不启动浏览器**：模拟执行器只返回结构化结果，不接入 MCP/Harness；
3. **绝不碰真实资产**：只写 ``--output`` 指定的目录（默认 ``demo/``），
   仓库 ``requirements/`` 下的真实需求产物一个字节都不会被改动。

### 为什么资产 ID 是 REQ-900 / TC-9001 而不是 REQ-DEMO-001

四个资产 schema（requirement / ui-inventory / testcase / coverage）都把 ID 约束为
``^(REQ|UI|TC|COV)-[0-9]+$``，带字母段的 ``REQ-DEMO-001`` 无法通过校验。而 Demo 的价值
恰恰在于**走真实的校验链路**，所以这里改用一段预留数字区间（9xx）来表达"独立且不占用
真实业务序列"：现有真实资产是 001–026 与 TC-0xxxx，9xx 段与它们不会相遇；
再加上 Demo 只存在于 ``demo/`` 目录（永远不进 ``requirementsRoot``），碰撞在结构上不可能。
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any

from .errors import WorkflowError

# ── Demo 身份（预留 9xx 数字区间，见模块 docstring）────────────────────────────
DEMO_REQ_ID = "REQ-900"
DEMO_UI_ID = "UI-900"
DEMO_COV_ID = "COV-900"
DEMO_TC_POSITIVE = "TC-9001"
DEMO_TC_NEGATIVE = "TC-9002"
DEMO_RUN_ID = "RUN-DEMO-OFFLINE-1"
DEMO_TITLE = "示例：订单查询"

# Demo 的入口地址。Demo 不会真的访问它（执行是模拟的），但 case.v1 要求
# entry.url 是绝对 http(s) URL，且 dry-run 对编造域名（*.example/placeholder）直接 blocked。
DEMO_BASE_URL = "http://localhost:8080"
DEMO_ENTRY_URL = f"{DEMO_BASE_URL}/order-query.html"

# case.v1 的产物**完全由 5-ui-automation/compiler 生成**，Demo 不自己拼 case 结构——
# 否则"演示产物"与"编译器产物"会各写一套格式并逐渐漂移。
CASE_VERSION = "case.v1"

# case.name 由编译器按 testcaseId 小写派生（契约要求 ^[a-z0-9][a-z0-9-]*$，不能含中文）
POSITIVE_CASE_NAME = DEMO_TC_POSITIVE.lower()
NEGATIVE_CASE_NAME = DEMO_TC_NEGATIVE.lower()

# 中文业务标题：用于文件名、报告与 case.title；与 case.name 是两回事
POSITIVE_TITLE = "按手机号查询订单"
NEGATIVE_TITLE = "手机号格式非法时提示"

REQ_FILE = f"requirement/{DEMO_REQ_ID}-订单查询.yaml"
UI_FILE = f"requirement/{DEMO_UI_ID}-订单查询页面.yaml"
SUMMARY_FILE = f"requirement/{DEMO_REQ_ID}-订单查询-需求分析汇总.md"
TC_POSITIVE_FILE = f"testcases/{DEMO_TC_POSITIVE}-{POSITIVE_TITLE}.yaml"
TC_NEGATIVE_FILE = f"testcases/{DEMO_TC_NEGATIVE}-{NEGATIVE_TITLE}.yaml"
CASE_POSITIVE_FILE = f"automation/case-{POSITIVE_CASE_NAME}.yaml"
CASE_NEGATIVE_FILE = f"automation/case-{NEGATIVE_CASE_NAME}.yaml"
COV_FILE = f"coverage/{DEMO_COV_ID}-订单查询覆盖矩阵.yaml"
COMPILE_REPORT_FILE = "automation/compile-report.yaml"
# 与 workflow.report.REPORT_FILENAME 同值；Demo 复用同一个报告渲染器
REPORT_FILE = "DELIVERY.md"
PAGES_FILE = "source/prd.pages.yaml"
HTML_FILE = "source/order-query.html"
PROTOTYPE_FILE = "source/prototype/order-query.svg"


# ── Demo 内容（唯一事实来源；`demo/` 目录由本模块生成，不手工维护）────────────

_HTML = """<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>订单查询（离线 Demo PRD）</title>
</head>
<body>
  <h1>订单查询</h1>
  <p>本文件是离线 Demo 的 PRD 源，不联网、不依赖 Axure，也不代表任何真实业务规则。</p>

  <h2>1. 页面元素</h2>
  <ul>
    <li>手机号输入框：请输入 11 位手机号</li>
    <li>查询按钮：查询</li>
    <li>订单列表：展示查询结果</li>
  </ul>

  <h2>2. 业务规则</h2>
  <ol>
    <li>手机号必须是 11 位数字，格式非法时提示"手机号格式不正确"，且不发起查询。</li>
    <li>查询无结果时展示空态文案"暂无订单"。</li>
  </ol>

  <h2>3. 边界与降级</h2>
  <ul>
    <li>输入框留空时点击查询，按格式非法处理。</li>
    <li>订单列表为空时仍展示表头。</li>
  </ul>
</body>
</html>
"""

_SVG = """<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">
  <rect width="320" height="180" fill="#ffffff" />
  <text x="16" y="32" font-size="14" fill="#333333">订单查询</text>
  <rect x="16" y="48" width="200" height="28" fill="none" stroke="#999999" />
  <text x="24" y="67" font-size="12" fill="#999999">请输入 11 位手机号</text>
  <rect x="228" y="48" width="64" height="28" fill="#f0f0f0" stroke="#999999" />
  <text x="248" y="67" font-size="12" fill="#333333">查询</text>
  <rect x="16" y="92" width="276" height="72" fill="none" stroke="#cccccc" />
  <text x="24" y="112" font-size="12" fill="#666666">订单列表</text>
</svg>
"""

_PAGES_YAML = """# 离线 Demo 的 PRD 页面清单。
# 真实需求由 1-prd-analysis/prd_fetch.py + prd_normalize.py 产出同名文件。
pages:
  - title: 订单查询
    url: order-query.html
"""

_REQ_YAML = f"""schemaVersion: testassets.v1
id: {DEMO_REQ_ID}
title: {DEMO_TITLE}
summary: 按手机号查询订单列表；手机号格式非法时给出提示且不发起查询。
acceptance:
  - 输入 11 位手机号并点击查询，列表展示该手机号名下订单
  - 手机号格式非法时提示"手机号格式不正确"，且不发起查询
  - 查询无结果时展示空态文案"暂无订单"
source:
  kind: html
  path: {HTML_FILE}
  section: 订单查询
fields:
  - name: 手机号
    type: string
    required: true
    rules: 11 位数字
claims:
  - id: CLM-900-001
    text: 手机号输入框限制 11 位数字
    classification: fact
    evidence:
      - type: text
        page: 订单查询
        source: {HTML_FILE}#页面元素
        quote: 请输入 11 位手机号
        confidence: 0.95
    conflicts_with: []
  - id: CLM-900-002
    text: 手机号格式非法时提示"手机号格式不正确"并终止查询
    classification: fact
    evidence:
      - type: text
        page: 订单查询
        source: {HTML_FILE}#业务规则
        quote: 格式非法时提示"手机号格式不正确"，且不发起查询
        confidence: 0.95
    conflicts_with: []
"""

_UI_YAML = f"""schemaVersion: testassets.v1
id: {DEMO_UI_ID}
source:
  reqId: {DEMO_REQ_ID}
  image: {PROTOTYPE_FILE}
page: 订单查询
elements:
  - name: 手机号输入框
    type: textbox
    locatorHint: null
    text: 请输入 11 位手机号
    confidence: 0.95
    status: ready
    evidence:
      - type: text
        page: 订单查询
        source: {HTML_FILE}#页面元素
        quote: 手机号输入框：请输入 11 位手机号
        confidence: 0.95
  - name: 查询按钮
    type: button
    locatorHint: null
    text: 查询
    confidence: 0.95
    status: ready
    evidence:
      - type: text
        page: 订单查询
        source: {HTML_FILE}#页面元素
        quote: 查询按钮：查询
        confidence: 0.95
  - name: 订单列表
    type: table
    locatorHint: null
    confidence: 0.9
    status: ready
    evidence:
      - type: image
        page: 订单查询
        source: {PROTOTYPE_FILE}
        quote: 订单列表区域
        confidence: 0.9
        box: [0.05, 0.51, 0.91, 0.4]
"""

_SUMMARY_MD = f"""# {DEMO_TITLE} — 需求分析汇总（离线 Demo）

> 本文件由 `python -m workflow demo --offline` 生成，用于演示完整汇总的形态。
> 它不是任何真实需求的交付物。

## 需求背景

这是离线 Demo 用的最小需求，目的是让新用户在不联网、不装外部能力的情况下，
看到「PRD → REQ/UI → TC → case → COV → DELIVERY」整条链路的产物长什么样。

## 核心功能

- 按手机号查询订单列表；
- 手机号格式非法时提示并终止查询；
- 查询无结果时展示空态。

## 交互流程

打开订单查询页面 → 输入 11 位手机号 → 点击查询 → 列表展示结果或空态。

## 数据设计

| 字段 | 类型 | 必填 | 校验规则 |
|---|---|---|---|
| 手机号 | string | 是 | 11 位数字 |

## 异常场景

- 手机号格式非法：提示「手机号格式不正确」，不发起查询；
- 手机号留空：按格式非法处理。

## 验收标准

1. 输入 11 位手机号并点击查询，列表展示该手机号名下订单；
2. 手机号格式非法时提示「手机号格式不正确」，且不发起查询；
3. 查询无结果时展示空态文案「暂无订单」。

## 技术风险

- Demo 仅覆盖查询链路，不包含登录、鉴权与真实后端调用。

## 待确认

- 无。Demo 资产为自包含示例，不涉及待确认业务规则。

## 资产索引

| 资产 ID | 文件 | 说明 |
|---|---|---|
| `{DEMO_REQ_ID}` | `{REQ_FILE}` | 需求文档 |
| `{DEMO_UI_ID}` | `{UI_FILE}` | 页面元素清单 |
| `{DEMO_TC_POSITIVE}` | `{TC_POSITIVE_FILE}` | 正向用例 |
| `{DEMO_TC_NEGATIVE}` | `{TC_NEGATIVE_FILE}` | 异常用例 |
| `{DEMO_COV_ID}` | `{COV_FILE}` | 覆盖矩阵 |

## 门禁结论

资产级溯源来自 `source.path`，事实 claim 均带 `evidence.source`，页面清单与
REQ/UI 的 `page` 一一对应，因此 `python validate.py --req-dir demo` 应为 `ready`。
"""

_TC_POSITIVE_YAML = f"""schemaVersion: testassets.v1
id: {DEMO_TC_POSITIVE}
reqId: {DEMO_REQ_ID}
title: {POSITIVE_TITLE}（正向）
priority: P1
type: functional
preconditions:
  - 已打开订单查询页面
steps:
  - step: 1
    action: navigate
    target:
      url: {DEMO_ENTRY_URL}
  - step: 2
    action: type
    target:
      kind: label
      label: 手机号
    value:
      kind: input
      name: phone
  - step: 3
    action: click
    target:
      kind: role
      role: button
      name: 查询
expected:
  - kind: visible
    locator:
      kind: text
      text: 订单列表
expectedResult: 订单列表展示该手机号名下订单，且可读取首个订单号
"""

_TC_NEGATIVE_YAML = f"""schemaVersion: testassets.v1
id: {DEMO_TC_NEGATIVE}
reqId: {DEMO_REQ_ID}
title: {NEGATIVE_TITLE}（异常）
priority: P1
type: negative
preconditions:
  - 已打开订单查询页面
steps:
  - step: 1
    action: navigate
    target:
      url: {DEMO_ENTRY_URL}
  - step: 2
    action: type
    target:
      kind: label
      label: 手机号
    value:
      kind: input
      name: phone_invalid
  - step: 3
    action: click
    target:
      kind: role
      role: button
      name: 查询
expected:
  - kind: visible
    locator:
      kind: text
      text: 手机号格式不正确
expectedResult: 页面提示"手机号格式不正确"，且不发起查询请求
"""

# Demo 的 TC 源（相对路径, 内容）：编译器需要来源路径才能写进编译报告
_DEMO_TC_SOURCES: tuple[tuple[str, str], ...] = (
    (TC_POSITIVE_FILE, _TC_POSITIVE_YAML),
    (TC_NEGATIVE_FILE, _TC_NEGATIVE_YAML),
)

_COV_YAML = f"""schemaVersion: testassets.v1
id: {DEMO_COV_ID}
results:
  - testcaseId: {DEMO_TC_POSITIVE}
    caseName: {POSITIVE_CASE_NAME}
    runId: {DEMO_RUN_ID}
    status: passed
  - testcaseId: {DEMO_TC_NEGATIVE}
    caseName: {NEGATIVE_CASE_NAME}
    runId: {DEMO_RUN_ID}
    status: passed
"""


def demo_testcases() -> list[dict[str, Any]]:
    """Demo 的 TC 对象（供编译器消费，也便于测试直接断言）。"""
    import yaml

    return [yaml.safe_load(text) for _source, text in _DEMO_TC_SOURCES]


def compiled_cases() -> dict[str, str]:
    """用**真实编译器**把 Demo 的 TC 编译成 case.v1，并附上聚合编译报告。

    Demo 不自己拼 case 结构：演示产物必须就是编译器产物。否则两套格式会各自演化，
    Demo 迟早演示出一个 Harness 根本不认的 case —— 而这种漂移在演示里几乎不会被发现。
    编译报告同理：它必须是 `compile_directory` 产出的同一种文件。
    """
    import yaml

    from .compiler_bridge import load_compiler

    compiler = load_compiler()
    results = []
    for source, text in _DEMO_TC_SOURCES:
        result = compiler.compile.compile_testcase(yaml.safe_load(text), source_path=source)
        if not result.ok:
            # Demo 的用例是随代码一起维护的，编译不过就说明 Demo 自己坏了，必须立刻暴露。
            raise WorkflowError(
                "CASE_COMPILE_FAILED",
                f"Demo 用例 {result.testcaseId} 未能干净编译："
                + "；".join(issue.formatted() for issue in result.issues),
                details={"testcaseId": result.testcaseId},
            )
        results.append(result)

    files: dict[str, str] = {
        f"automation/{compiler.compile.case_filename(result.caseName)}": compiler.compile.dump_case(result.case)
        for result in results
    }
    report = compiler.compile.build_report(results, [], output_dir="automation")
    files[f"automation/{compiler.compile.REPORT_FILENAME}"] = compiler.compile.dump_report(report)
    return files


def demo_files() -> dict[str, str]:
    """返回 Demo 的全部产物内容：``{相对路径: 文本}``。

    纯函数、结果确定——同一份代码任意次调用得到完全相同的字节，
    因此重复运行不会在仓库里留下无意义 diff。
    """
    manifest = {
        "reqId": DEMO_REQ_ID,
        "title": DEMO_TITLE,
        "tools": ["workflow-demo"],
        "modules": ["offline-demo"],
        "assets": {
            "source": [PAGES_FILE, HTML_FILE, PROTOTYPE_FILE],
            "requirement": [DEMO_REQ_ID, DEMO_UI_ID],
            "testcases": [DEMO_TC_POSITIVE, DEMO_TC_NEGATIVE],
            "automation": [
                f"case-{POSITIVE_CASE_NAME}.yaml",
                f"case-{NEGATIVE_CASE_NAME}.yaml",
            ],
            "coverage": [DEMO_COV_ID],
        },
        "demo": {"offline": True, "runId": DEMO_RUN_ID},
    }

    files = {
        PAGES_FILE: _PAGES_YAML,
        HTML_FILE: _HTML,
        PROTOTYPE_FILE: _SVG,
        REQ_FILE: _REQ_YAML,
        UI_FILE: _UI_YAML,
        SUMMARY_FILE: _SUMMARY_MD,
        TC_POSITIVE_FILE: _TC_POSITIVE_YAML,
        TC_NEGATIVE_FILE: _TC_NEGATIVE_YAML,
        COV_FILE: _COV_YAML,
        "manifest.yaml": _dump_yaml(manifest),
    }
    files.update(compiled_cases())
    # 注意：这里**不含** DELIVERY.md。它是派生报告，唯一生产者是
    # `report.write_report`（需要读磁盘上的产物才能汇总，含风险覆盖）。
    # Demo 曾经自己拼一份，于是同一份产物有了两个生产者——同类分叉在
    # compile-report.yaml 上已经踩过一次。
    return files


def _dump_yaml(payload: Any) -> str:
    import yaml

    return yaml.safe_dump(payload, allow_unicode=True, sort_keys=False, default_flow_style=False)


@dataclass
class DemoResult:
    """一次离线 Demo 的结果摘要，供 CLI 与报告消费。"""

    outputDir: str
    mode: str
    status: str
    runId: str
    files: list[str]
    assets: dict[str, list[str]]
    execute: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        return {
            "outputDir": self.outputDir,
            "mode": self.mode,
            "status": self.status,
            "runId": self.runId,
            "files": list(self.files),
            "assets": dict(self.assets),
            "execute": self.execute,
        }


def simulate_execution() -> dict[str, Any]:
    """模拟执行器：只返回结构化结果。

    不启动浏览器、不调用 MCP、不读取网络。之所以存在，是为了让 Demo 能在
    "什么都没配"的机器上跑完整条链路，并且明确标注这是模拟结果而非真实执行。
    """
    return {
        "status": "passed",
        "mode": "offline",
        "simulated": True,
        "runId": DEMO_RUN_ID,
        "results": [
            {
                "testcaseId": DEMO_TC_POSITIVE,
                "caseName": POSITIVE_CASE_NAME,
                "status": "passed",
                "attribution": None,
                "evidence": {"note": "offline simulation"},
            },
            {
                "testcaseId": DEMO_TC_NEGATIVE,
                "caseName": NEGATIVE_CASE_NAME,
                "status": "passed",
                "attribution": None,
                "evidence": {"note": "offline simulation"},
            },
        ],
    }


def materialize_demo(target_dir: Path, mode: str = "offline") -> DemoResult:
    """把 Demo 产物写到 ``target_dir``，返回结果摘要。

    只写 ``target_dir`` 之下；不读取也不修改仓库里的真实需求资产。
    """
    target = Path(target_dir)
    try:
        target.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise WorkflowError(
            "OUTPUT_NOT_WRITABLE",
            f"无法创建 Demo 输出目录：{target}",
            details={"outputDir": str(target), "error": str(exc)},
        ) from exc

    # 先落盘全部**资产**产物；DELIVERY.md 之后由报告渲染器生成。
    files = demo_files()
    written: list[str] = []
    for relative, content in files.items():
        destination = target / relative
        try:
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_text(content, encoding="utf-8")
        except OSError as exc:
            raise WorkflowError(
                "OUTPUT_NOT_WRITABLE",
                f"无法写入 Demo 产物：{destination}",
                details={"path": str(destination), "error": str(exc)},
            ) from exc
        written.append(relative)

    execute = simulate_execution()

    assets = {
        "需求/页面元素": [f"{DEMO_REQ_ID}（{REQ_FILE}）", f"{DEMO_UI_ID}（{UI_FILE}）"],
        "测试用例": [f"{DEMO_TC_POSITIVE}（{TC_POSITIVE_FILE}）", f"{DEMO_TC_NEGATIVE}（{TC_NEGATIVE_FILE}）"],
        "编译产物": [CASE_POSITIVE_FILE, CASE_NEGATIVE_FILE],
        "覆盖矩阵": [f"{DEMO_COV_ID}（{COV_FILE}）"],
    }

    result = DemoResult(
        outputDir=str(target).replace("\\", "/"),
        mode=mode,
        status=execute["status"],
        runId=DEMO_RUN_ID,
        files=sorted(written),  # DELIVERY.md 生成后补进来
        assets=assets,
        execute=execute,
    )

    # 机器相关记录（绝对路径 + 时间戳）单独放在 .run/ 下并被 .gitignore 忽略，
    # 保证 Demo 的资产文件本身是确定性的。
    run_record = {
        "runId": DEMO_RUN_ID,
        "mode": mode,
        "outputDir": result.outputDir,
        "recordedAt": datetime.now(timezone(timedelta(hours=8))).isoformat(timespec="seconds"),
        "execute": execute,
    }
    run_dir = target / ".run"
    run_dir.mkdir(parents=True, exist_ok=True)
    (run_dir / f"{DEMO_RUN_ID}.json").write_text(
        json.dumps(run_record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    # DELIVERY.md 最后生成：它要汇总上面所有已落盘的产物（含风险与覆盖）。
    # 用报告渲染器而不是自己拼——同一份产物只能有一个生产者。
    from . import report as report_module

    report_path = report_module.write_report(target)
    result.files = sorted([*written, report_path.name])

    return result


__all__ = [
    "CASE_VERSION",
    "DEMO_COV_ID",
    "DEMO_REQ_ID",
    "DEMO_RUN_ID",
    "DEMO_TC_NEGATIVE",
    "DEMO_TC_POSITIVE",
    "DEMO_TITLE",
    "DEMO_UI_ID",
    "DemoResult",
    "REPORT_FILE",
    "demo_files",
    "materialize_demo",
    "simulate_execution",
]
