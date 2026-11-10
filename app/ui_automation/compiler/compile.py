"""编译流水线：``TC-`` → ``case.v1``。

对外两个入口：

- :func:`compile_testcase` —— 纯函数，输入 TC 对象，输出 :class:`CompileResult`；
- :func:`compile_directory` —— 批量，单个失败不影响其余用例，但汇总结果里失败会被显式列出。

## 与计划的一处结构性差异

计划要求把 ``compileStatus`` / ``compileWarnings`` 写进 case。但外部 ``case.v1`` 契约
（`case-schema.ts` 的 zod 定义）**没有这两个字段**，写进去会被 zod 静默 strip 掉，
等于把警告藏起来。因此这里改为：

- case 自身用契约已有的 ``status: active | needs-review`` 表达"是否完全可执行"；
- 警告放在编译报告（:class:`CompileResult`）里，由 CLI/编排器呈现，一条都不丢。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
from pathlib import Path
from typing import Any

import jsonschema
import yaml

from . import CASE_SCHEMA_PATH, CASE_SCHEMA_VERSION, COMPILER_VERSION
from .actions import collect_required_inputs, compile_step, extract_entry_url, validate_base_url
from .assertions import compile_assertions
from .errors import CompileError, CompileIssue
from .models import CompileResult

DEFAULT_PLATFORM = "web"
DEFAULT_DRIVER_KIND = "playwright"
DEFAULT_BROWSER = "chromium"

# 编译产物命名（5-ui-automation/SKILL.md：automation/case-<name>.yaml）
CASE_FILE_PREFIX = "case-"

# case.name 会被 Harness 用作 cases/<name>/ 目录名，留足文件系统余量
MAX_CASE_NAME_LENGTH = 60

# 编译报告（一次编译一份聚合报告，而不是每条用例一个文件）
REPORT_FILENAME = "compile-report.yaml"
REPORT_SCHEMA_VERSION = "compile-report.v1"

# 外部 TC 资产 schema 的 id 约束（派生 case.name 与是否需要人工确认的判据）
TESTCASE_ID_PATTERN = re.compile(r"^(TC-[0-9]+|asset-tc-[A-Za-z0-9-]+)$")

_schema_cache: dict[str, Any] | None = None


def load_case_schema() -> dict[str, Any]:
    """加载 case.v1 JSON Schema（懒加载 + 缓存）。"""
    global _schema_cache
    if _schema_cache is None:
        if not CASE_SCHEMA_PATH.exists():
            raise CompileError(
                "CASE_COMPILE_FAILED",
                f"缺少 case schema：{CASE_SCHEMA_PATH}",
                details={"path": str(CASE_SCHEMA_PATH)},
            )
        _schema_cache = json.loads(CASE_SCHEMA_PATH.read_text(encoding="utf-8"))
    return _schema_cache


def validate_case(case: dict[str, Any]) -> list[str]:
    """按 `schema/case-v1.schema.json` 校验编译结果。返回错误列表（空 = 通过）。"""
    validator = jsonschema.Draft7Validator(load_case_schema())
    errors = sorted(validator.iter_errors(case), key=lambda e: list(e.path))
    return [
        f"{'/'.join(str(part) for part in error.path) or '<root>'}: {error.message}"
        for error in errors
    ]


def case_name_for(testcase_id: str) -> str:
    """由 testcaseId 派生合法的 ``case.name``（外部约束 ``^[a-z0-9][a-z0-9-]*$``）。

    这里**不能**用 ``str.isalnum()`` 过滤字符：Python 里它对中文返回 ``True``，
    于是 ``TC-9001-按手机号查询订单`` 会派生出含中文的名字，被外部 schema 判
    ``name: Invalid``。必须显式限定 ASCII ``[a-z0-9-]``。

    派生规则（确定性）：
    1. 只保留 ASCII 合法字符，其余（中文、空格、下划线等）折叠成 ``-``；
    2. 折叠后若为空（ID 完全没有可用 ASCII 部分），退回稳定 hash 派生；
    3. 过长时截断并附 hash 后缀，避免截断造成的碰撞。
    """
    raw = str(testcase_id or "").strip()
    if not raw:
        raise CompileError("CASE_COMPILE_FAILED", "测试用例缺少 id，无法派生 case name", path="id")

    lowered = raw.lower()
    ascii_only = "".join(char if re.fullmatch(r"[a-z0-9-]", char) else "-" for char in lowered)
    ascii_only = re.sub(r"-{2,}", "-", ascii_only).strip("-")

    if not ascii_only or not re.match(r"^[a-z0-9]", ascii_only):
        digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:8]
        return f"tc-{digest}"

    if len(ascii_only) > MAX_CASE_NAME_LENGTH:
        digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()[:8]
        keep = ascii_only[: MAX_CASE_NAME_LENGTH - len(digest) - 1].rstrip("-")
        ascii_only = f"{keep}-{digest}"
    return ascii_only


def compile_testcase(
    testcase: Any,
    *,
    source_path: str | None = None,
    base_url: str | None = None,
    platform: str = DEFAULT_PLATFORM,
    driver_kind: str = DEFAULT_DRIVER_KIND,
    browser: str = DEFAULT_BROWSER,
) -> CompileResult:
    """把单个 TC 对象编译为 case.v1。"""
    if not isinstance(testcase, dict):
        raise CompileError("CASE_COMPILE_FAILED", "测试用例必须是对象")

    testcase_id = testcase.get("id")
    if not isinstance(testcase_id, str) or not testcase_id.strip():
        raise CompileError("CASE_COMPILE_FAILED", "测试用例缺少 id", path="id")

    raw_steps = testcase.get("steps")
    if not isinstance(raw_steps, list) or not raw_steps:
        raise CompileError(
            "CASE_COMPILE_FAILED", "测试用例缺少 steps", testcaseId=testcase_id, path="steps"
        )

    # --base-url 是用户输入，必须与 entry.url 走同一套校验（曾经它能绕过全部检查）。
    # 先在编译步骤之前规范化，保证相对路径拼接用的也是规范化后的基准地址。
    normalized_base: str | None = None
    if base_url:
        normalized_base = validate_base_url(base_url, testcase_id=testcase_id)

    issues: list[CompileIssue] = []
    if not TESTCASE_ID_PATTERN.match(testcase_id):
        # 把"输入 ID 不合法"说清楚。否则它只会在后面表现为
        # "产出的 case 不符合 schema（编译器缺陷）"，把人带到完全错误的方向。
        issues.append(
            CompileIssue(
                "TESTCASE_ID_NOT_SCHEMA_CONFORMANT",
                f"testcaseId {testcase_id!r} 不符合用例资产 ID 约定（^TC-[0-9]+$ 或 asset-tc-*）；"
                "case name 已按 ASCII 规则派生的稳定值，但这属于输入问题，需人工确认",
                severity="warning",
                testcaseId=testcase_id,
                path="id",
            )
        )

    compiled_steps = [
        compile_step(step, testcase_id=testcase_id, index=index, base_url=normalized_base)
        for index, step in enumerate(raw_steps)
    ]

    entry_url = extract_entry_url(compiled_steps)
    if entry_url is None:
        entry_url = normalized_base
    if entry_url is None:
        raise CompileError(
            "CASE_COMPILE_FAILED",
            "case 需要入口地址：请提供至少一个 navigate 步骤（或用 --base-url 指定基准地址）",
            testcaseId=testcase_id,
            path="steps",
        )

    assertions, assertion_issues = compile_assertions(testcase.get("expected"), testcase_id=testcase_id)
    issues.extend(assertion_issues)

    title = testcase.get("title")
    description = testcase.get("expectedResult")
    if not isinstance(description, str) or not description.strip():
        # case.v1 的 description 是必填；用 title 兜底但记一条警告，不编造业务描述。
        description = title if isinstance(title, str) and title.strip() else testcase_id
        issues.append(
            CompileIssue(
                "DESCRIPTION_FALLBACK",
                "缺少 expectedResult，case.description 回退为标题；建议补齐人读预期",
                severity="warning",
                testcaseId=testcase_id,
                path="expectedResult",
            )
        )

    name = case_name_for(testcase_id)
    status = "needs-review" if issues else "active"

    case: dict[str, Any] = {
        "schemaVersion": CASE_SCHEMA_VERSION,
        "name": name,
        "title": title if isinstance(title, str) and title.strip() else testcase_id,
        "description": description,
        "platform": platform,
        "driver": {"kind": driver_kind, "browser": browser},
        "entry": {"url": entry_url},
        "requiredInputs": collect_required_inputs(compiled_steps),
        "successAssertions": assertions,
        "status": status,
        "steps": compiled_steps,
    }

    # 输出前先自校验：把编译器自身的 bug 挡在写文件之前，而不是留给 dry-run 去发现。
    schema_errors = validate_case(case)
    if schema_errors:
        raise CompileError(
            "CASE_COMPILE_FAILED",
            "编译器产出的 case 不符合 case.v1 schema（编译器缺陷）：" + "；".join(schema_errors),
            testcaseId=testcase_id,
            details={"schemaErrors": schema_errors},
        )

    return CompileResult(
        testcaseId=testcase_id,
        caseName=name,
        status="ok" if status == "active" else "needs_review",
        case=case,
        issues=issues,
        reqId=testcase.get("reqId") if isinstance(testcase.get("reqId"), str) else None,
        sourcePath=source_path,
        compilerVersion=COMPILER_VERSION,
    )


def load_testcase(path: Path) -> dict[str, Any]:
    try:
        payload = yaml.safe_load(Path(path).read_text(encoding="utf-8"))
    except yaml.YAMLError as exc:
        raise CompileError(
            "CASE_COMPILE_FAILED", f"TC YAML 解析失败：{exc}", details={"path": str(path)}
        ) from exc
    if not isinstance(payload, dict):
        raise CompileError(
            "CASE_COMPILE_FAILED", "TC 文件根节点不是对象", details={"path": str(path)}
        )
    return payload


def compile_case_file(
    path: Path,
    *,
    base_url: str | None = None,
    source_label: str | None = None,
) -> CompileResult:
    """编译单个 TC 文件。``source_label`` 用于记录可移植的来源路径（相对于需求目录）。"""
    path = Path(path)
    return compile_testcase(
        load_testcase(path),
        source_path=source_label if source_label is not None else str(path),
        base_url=base_url,
    )


def relative_posix(path: Path | str, root: Path | str) -> str:
    """尽量给出相对 ``root`` 的 POSIX 路径；不在其下时原样返回。

    报告里写绝对路径会让产物绑定到某一台机器：换台机器 diff 全是噪音，
    也没法作为交付物归档。
    """
    path = Path(path)
    root = Path(root)
    try:
        return path.resolve().relative_to(root.resolve()).as_posix()
    except (ValueError, OSError):
        return path.as_posix()


def case_filename(case_name: str) -> str:
    return f"{CASE_FILE_PREFIX}{case_name}.yaml"


def dump_case(case: dict[str, Any]) -> str:
    """稳定序列化：保留插入顺序、禁用锚点，保证"同一输入 → 同一字节"。"""
    return yaml.safe_dump(case, allow_unicode=True, sort_keys=False, default_flow_style=False)


def write_case(result: CompileResult, output_dir: Path) -> Path:
    """把编译结果写入 ``output_dir/case-<name>.yaml``。"""
    if result.case is None:
        raise CompileError(
            "CASE_COMPILE_FAILED",
            "编译结果为空，无法写入",
            testcaseId=result.testcaseId,
        )
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    destination = output_dir / case_filename(result.caseName)
    destination.write_text(dump_case(result.case), encoding="utf-8")
    return destination


def build_report(
    results: list[CompileResult],
    failures: list[dict[str, Any]] | None = None,
    *,
    output_dir: str = "automation",
) -> dict[str, Any]:
    """把一次编译的结论汇总成一份**可落盘、可重读**的报告。

    为什么必须有它：case 自身的 ``status: needs-review`` 只能说明"有问题"，
    无法回答"到底哪里有问题"。编译结束后再打开需求目录时，
    没有报告就只能靠重新编译去复现——而输入可能已经变了。

    两条刻意的取舍：

    - **不写时间戳、不写绝对路径**：报告是产物的一部分，逐字节确定才谈得上 diff 与归档；
      机器相关信息属于 manifest 的 ``run`` 段。
    - **不写需求目录名**：报告就放在该目录里，写自己的目录名是冗余信息；
      更要紧的是——Demo 生成器与 `workflow compile <dir>` 是两个生产者，
      冗余字段会让两者产出不一致（同一份产物两种内容）。
    """
    failures = failures or []
    needs_review = [result.testcaseId for result in results if not result.ok]

    testcases: list[dict[str, Any]] = []
    for result in results:
        entry: dict[str, Any] = {
            "testcaseId": result.testcaseId,
            "reqId": result.reqId,
            "caseName": result.caseName,
            "casePath": f"{output_dir}/{case_filename(result.caseName)}" if output_dir else case_filename(result.caseName),
            "status": "needs-review" if not result.ok else "ok",
            "sourcePath": result.sourcePath,
            "issues": [issue.to_dict() for issue in result.issues],
        }
        testcases.append(entry)

    return {
        "schemaVersion": REPORT_SCHEMA_VERSION,
        "contractVersion": CASE_SCHEMA_VERSION,
        "compilerVersion": COMPILER_VERSION,
        "summary": {
            "total": len(results) + len(failures),
            "compiled": len(results),
            "needsReview": len(needs_review),
            "failed": len(failures),
        },
        "testcases": testcases,
        "failures": failures,
    }


def dump_report(report: dict[str, Any]) -> str:
    return yaml.safe_dump(report, allow_unicode=True, sort_keys=False, default_flow_style=False)


def write_report(report: dict[str, Any], output_dir: Path) -> Path:
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    destination = output_dir / REPORT_FILENAME
    _write_text_atomic(destination, dump_report(report))
    return destination


def _write_text_atomic(path: Path, text: str) -> None:
    """同目录临时文件 + os.replace：不留半份报告。"""
    tmp = path.with_name(f".{path.name}.tmp")
    try:
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, path)
    except OSError:
        try:
            tmp.unlink()
        except OSError:
            pass
        raise


def compile_directory(
    req_dir: Path | str,
    *,
    base_url: str | None = None,
    output_dir: Path | str | None = None,
    write: bool = True,
) -> dict[str, Any]:
    """批量编译 ``<req_dir>/testcases/**/*.yaml``。

    单条失败不影响其他用例；结果里失败项会被完整列出，调用方据此决定退出码。
    报告中的路径一律相对需求目录，保证产物可移植、可归档。
    """
    req_dir = Path(req_dir)
    testcase_dir = req_dir / "testcases"
    if not testcase_dir.exists():
        testcase_dir = req_dir / "testcase"
    target_dir = Path(output_dir) if output_dir else req_dir / "automation"

    paths: list[Path] = []
    if testcase_dir.exists():
        paths = sorted(
            set(testcase_dir.rglob("*.yaml")) | set(testcase_dir.rglob("*.yml"))
        )

    results: list[CompileResult] = []
    failures: list[dict[str, Any]] = []
    written: list[str] = []

    for path in paths:
        source_label = relative_posix(path, req_dir)
        try:
            result = compile_case_file(path, base_url=base_url, source_label=source_label)
        except CompileError as exc:
            failures.append({"sourcePath": source_label, "issues": [exc.to_issue().to_dict()]})
            continue

        if write:
            destination = write_case(result, target_dir)
            written.append(str(destination).replace("\\", "/"))
        results.append(result)

    output_label = relative_posix(target_dir, req_dir) if target_dir != req_dir else ""
    report = build_report(results, failures, output_dir=output_label or "automation")
    if write:
        written.append(str(write_report(report, target_dir)))

    return {
        "reqDir": str(req_dir).replace("\\", "/"),
        "outputDir": str(target_dir).replace("\\", "/"),
        "compilerVersion": COMPILER_VERSION,
        "total": len(paths),
        "compiled": len(results),
        "needsReview": [r.testcaseId for r in results if not r.ok],
        "failed": failures,
        "written": written,
        "report": report,
        "results": [r.to_dict() for r in results],
        "ok": not failures,
    }


__all__ = [
    "CASE_FILE_PREFIX",
    "MAX_CASE_NAME_LENGTH",
    "REPORT_FILENAME",
    "REPORT_SCHEMA_VERSION",
    "build_report",
    "case_filename",
    "case_name_for",
    "compile_case_file",
    "compile_directory",
    "compile_testcase",
    "dump_case",
    "dump_report",
    "load_case_schema",
    "load_testcase",
    "relative_posix",
    "validate_case",
    "write_case",
    "write_report",
]
