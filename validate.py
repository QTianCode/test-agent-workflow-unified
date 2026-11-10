#!/usr/bin/env python3
"""validate.py — 确定性 schema 校验器

按各工具目录 `*/schema/` 的 JSON Schema 校验各类测试资产 YAML，非法则列出错误路径并退回。
定位：AI 语义判断（skill）产出的机读资产，由本工具做确定性兜底（"能写代码就不让 AI 每次猜"）。

资产类型由资产内的 `id` 前缀自动推断：
  REQ- → requirement      TC-  → testcase       UI- → ui-inventory
  IMP- → impact           REV- → review         COV- → coverage

用法：
  python validate.py <asset.yaml> [<asset2.yaml> ...]   # 校验指定资产（严格：任何问题报错）
  python validate.py --dir <dir>                        # 递归校验目录下资产（宽松：跳过非资产）
  python validate.py --schema testcase <asset.yaml>     # 显式指定 schema 名，覆盖自动推断
  python validate.py --req-dir <需求目录>                # schema + 交付质量硬门禁，统一入口
  python validate.py --dir <dir> --json                 # 机器可读（stdout 仅 JSON）
  python validate.py --dir <dir> --ascii                # ASCII 符号，兼容 GBK 控制台

退出码：0=全部通过；1=存在校验失败；2=用法错误。
质量硬门禁说明：schema 通过不代表需求分析完成；`--req-dir` 会同时检查页面覆盖、
证据 sourceRef、汇总完整性和源缺失（镜像/归一化失败）。

依赖：jsonschema + pyyaml（见 requirements.txt）。
"""

import argparse
import importlib.util
import json
import sys
from pathlib import Path

import jsonschema
import yaml

# 项目根（本文件位于 <root>/validate.py），schema 均相对此定位，不硬编码绝对路径
ROOT = Path(__file__).resolve().parent
SEMANTIC_VALIDATOR_PATH = ROOT / "app" / "prd_analysis" / "semantic_validate.py"
PRD_GATE_PATH = ROOT / "app" / "prd_analysis" / "prd_gate.py"
TESTCASE_GATE_PATH = ROOT / "app" / "testcase_generation" / "testcase_gate.py"
REVIEW_GATE_PATH = ROOT / "app" / "completeness_review" / "review_gate.py"
IMPACT_GATE_PATH = ROOT / "app" / "code_review" / "impact_gate.py"
AUTOMATION_GATE_PATH = ROOT / "app" / "ui_automation" / "automation_gate.py"

# 输出符号：--ascii（或控制台不支持 UTF-8）时改用 ASCII，
# 避免 Windows GBK 代码页因 ✓/✗ 抛 UnicodeEncodeError。
SYMBOLS_UNICODE = {"pass": "✓", "fail": "✗", "warn": "!", "info": "·", "skip": "-"}
SYMBOLS_ASCII = {"pass": "[PASS]", "fail": "[FAIL]", "warn": "[WARN]", "info": "[INFO]", "skip": "[SKIP]"}


def _symbols(ascii_mode=False):
    """按输出模式返回符号表。"""
    return SYMBOLS_ASCII if ascii_mode else SYMBOLS_UNICODE


def _configure_utf8_output():
    """尽力把 stdout/stderr 切到 UTF-8；失败返回 False（调用方降级为 ASCII）。"""
    return _reconfigure_output(encoding="utf-8")


def _configure_safe_output():
    """只关闭「无法编码即崩溃」的风险，保留控制台原生编码。

    用于 --ascii：GBK 控制台保持 GBK（中文照常可读），符号走 ASCII，
    既不因 ✓/✗ 崩溃，也不会把中文变成 UTF-8 乱码。
    """
    return _reconfigure_output(encoding=None)


def _reconfigure_output(encoding=None):
    ok = True
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            continue
        kwargs = {"errors": "replace"}
        if encoding:
            kwargs["encoding"] = encoding
        try:
            reconfigure(**kwargs)
        except (ValueError, OSError, AttributeError):
            ok = False
    return ok

# 资产 id 前缀 → schema 相对路径（确定性映射，不依赖目录扫描）
PREFIX_TO_SCHEMA = {
    "asset-": "schemas/asset.schema.json",
    "REQ-": "schemas/requirement.schema.json",
    "TC-": "schemas/testcase.schema.json",
    "UI-": "schemas/ui-inventory.schema.json",
    "IMP-": "schemas/code-review.schema.json",
    "REV-": "schemas/completeness-review.schema.json",
    "COV-": "schemas/coverage.schema.json",
}


def load_yaml(path):
    with open(path, "r", encoding="utf-8") as f:
        return yaml.safe_load(f)


def resolve_schema_path(asset_id):
    """由资产 id 前缀推断 schema 文件路径；匹配不到返回 None。"""
    for prefix, schema_rel in PREFIX_TO_SCHEMA.items():
        if asset_id.startswith(prefix):
            return ROOT / schema_rel
    return None


def load_schema_by_name(name):
    """按 schema 名（如 testcase）查找 schema 文件，用于 --schema 显式指定。"""
    for schema_rel in PREFIX_TO_SCHEMA.values():
        p = ROOT / schema_rel
        if p.stem == name or p.name == f"{name}.schema.json":
            return p
    return None


def load_semantic_validator():
    """Load the semantic checker without turning the hyphenated tool dir into a package."""
    spec = importlib.util.spec_from_file_location("prd_semantic_validate", SEMANTIC_VALIDATOR_PATH)
    if spec is None or spec.loader is None:
        return None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_prd_gate():
    """Load the read-only quality gate module (page/evidence/summary/source checks)."""
    spec = importlib.util.spec_from_file_location("prd_quality_gate", PRD_GATE_PATH)
    if spec is None or spec.loader is None:
        return None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_testcase_gate():
    """Load the testcase quality gate module (steps/expected/acceptance mapping)."""
    spec = importlib.util.spec_from_file_location("testcase_quality_gate", TESTCASE_GATE_PATH)
    if spec is None or spec.loader is None:
        return None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_review_gate():
    """Load the completeness review quality gate module."""
    spec = importlib.util.spec_from_file_location("review_quality_gate", REVIEW_GATE_PATH)
    if spec is None or spec.loader is None:
        return None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_impact_gate():
    """Load the code review impact quality gate module."""
    spec = importlib.util.spec_from_file_location("impact_quality_gate", IMPACT_GATE_PATH)
    if spec is None or spec.loader is None:
        return None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_automation_gate():
    """Load the UI automation quality gate module."""
    spec = importlib.util.spec_from_file_location("automation_quality_gate", AUTOMATION_GATE_PATH)
    if spec is None or spec.loader is None:
        return None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def requirement_asset_paths(req_dir):
    """列出需求目录下的资产 YAML（requirement/ 与 testcase/ 都要校验）。"""
    req_dir = Path(req_dir)
    paths = []
    for name in ("requirement", "testcase", "review"):
        base = req_dir / name
        if base.exists():
            paths.extend(sorted(set(base.rglob("*.yaml")) | set(base.rglob("*.yml"))))
    if paths:
        return paths
    return sorted(set(req_dir.rglob("*.yaml")) | set(req_dir.rglob("*.yml")))


def validate_requirement_dir_result(req_dir, schema_name=None, ascii_mode=False):
    """统一入口的结构化版本：schema 校验 + 交付质量硬门禁。

    同时返回人读 ``lines`` 与机器可读字段，保证 ``--json`` 与 ``workflow validate``
    两条消费路径同源，不会出现“人读说通过、机器说失败”的分叉。
    """
    sym = _symbols(ascii_mode)
    req_dir = Path(req_dir)
    lines = ["=== schema 校验 ==="]
    schema_ok = True
    seen_assets = False

    for path in requirement_asset_paths(req_dir):
        ok, msgs = validate_asset(path, schema_name=schema_name, ascii_mode=ascii_mode)
        # 宽松模式：跳过无法推断 schema 的非资产文件（如 manifest.yaml）
        if not ok and any("无法推断 schema" in m or "缺少 id 字段" in m for m in msgs):
            continue
        seen_assets = True
        schema_ok = schema_ok and ok
        lines.extend(msgs)
    if not seen_assets:
        schema_ok = False
        lines.append(f"  {sym['fail']} 未找到可校验资产：{req_dir}")

    lines.append("")
    lines.append("=== 交付质量硬门禁 ===")
    gate_ok = True
    gate_payload = {"status": "unknown", "metrics": {}, "issues": [], "advisories": []}
    gate = load_prd_gate()
    if gate is None:
        gate_ok = False
        lines.append(f"  {sym['fail']} 无法加载 prd_gate.py")
    else:
        result = gate.evaluate_requirement_dir(req_dir)
        gate_ok = result["status"] == "ready"
        gate_payload = {
            "status": result["status"],
            "metrics": result["metrics"],
            "issues": result["issues"],
            "advisories": result.get("advisories") or [],
        }
        lines.append(f"  status: {result['status']}")
        lines.append(f"  metrics: {json.dumps(result['metrics'], ensure_ascii=False)}")
        for issue in result["issues"]:
            lines.append(f"  {sym['fail']} [{issue['kind']}] {issue['message']}")
            for item in issue.get("items") or []:
                lines.append(f"      - {item}")
        for advisory in result.get("advisories") or []:
            lines.append(f"  {sym['warn']} [{advisory['kind']}] {advisory['message']}")
            for item in advisory.get("items") or []:
                lines.append(f"      - {item}")
        if gate_ok:
            lines.append(f"  {sym['pass']} 页面覆盖、证据、汇总与源完整（无阻断项）")

    lines.append("")
    lines.append("=== 用例质量门禁 ===")
    testcase_ok = True
    testcase_payload = {"status": "unknown", "metrics": {}, "issues": [], "advisories": []}
    testcase_gate = load_testcase_gate()
    if testcase_gate is None:
        testcase_ok = False
        lines.append(f"  {sym['fail']} 无法加载 testcase_gate.py")
    else:
        testcase_result = testcase_gate.evaluate_requirement_dir(req_dir)
        testcase_payload = {
            "status": testcase_result.get("status", "unknown"),
            "metrics": testcase_result.get("metrics") or {},
            "issues": testcase_result.get("issues") or [],
            "advisories": testcase_result.get("advisories") or [],
        }
        if testcase_result.get("skipped"):
            lines.append("  · 目录内没有用例资产，跳过")
        else:
            testcase_ok = testcase_result["status"] == "ready"
            lines.append(f"  status: {testcase_result['status']}")
            lines.append(
                f"  metrics: {json.dumps(testcase_result['metrics'], ensure_ascii=False)}"
            )
            for issue in testcase_result["issues"]:
                lines.append(f"  {sym['fail']} [{issue['kind']}] {issue['message']}")
                for item in issue.get("items") or []:
                    lines.append(f"      - {item}")
            for advisory in testcase_result.get("advisories") or []:
                lines.append(f"  {sym['warn']} [{advisory['kind']}] {advisory['message']}")
                for item in advisory.get("items") or []:
                    lines.append(f"      - {item}")
            if testcase_ok:
                lines.append(f"  {sym['pass']} 用例步骤、断言与验收覆盖完整（无阻断项）")

    lines.append("")
    lines.append("=== 评审质量门禁 ===")
    review_ok = True
    review_payload = {"status": "unknown", "metrics": {}, "issues": [], "advisories": []}
    review_gate = load_review_gate()
    if review_gate is None:
        review_ok = False
        lines.append(f"  {sym['fail']} 无法加载 review_gate.py")
    else:
        review_result = review_gate.evaluate_requirement_dir(req_dir)
        review_payload = {
            "status": review_result.get("status", "unknown"),
            "metrics": review_result.get("metrics") or {},
            "issues": review_result.get("issues") or [],
            "advisories": review_result.get("advisories") or [],
        }
        if review_result.get("skipped"):
            lines.append("  · 目录内没有评审资产，跳过")
        else:
            review_ok = review_result["status"] == "ready"
            lines.append(f"  status: {review_result['status']}")
            lines.append(
                f"  metrics: {json.dumps(review_result['metrics'], ensure_ascii=False)}"
            )
            for issue in review_result["issues"]:
                lines.append(f"  {sym['fail']} [{issue['kind']}] {issue['message']}")
                for item in issue.get("items") or []:
                    lines.append(f"      - {item}")
            for advisory in review_result.get("advisories") or []:
                lines.append(f"  {sym['warn']} [{advisory['kind']}] {advisory['message']}")
                for item in advisory.get("items") or []:
                    lines.append(f"      - {item}")
            if review_ok:
                lines.append(f"  {sym['pass']} 评审结论完整且与检索证据一致（无阻断项）")

    lines.append("")
    lines.append("=== 变更影响门禁 ===")
    impact_ok = True
    impact_payload = {"status": "unknown", "metrics": {}, "issues": [], "advisories": []}
    impact_gate = load_impact_gate()
    if impact_gate is None:
        impact_ok = False
        lines.append(f"  {sym['fail']} 无法加载 impact_gate.py")
    else:
        impact_result = impact_gate.evaluate_requirement_dir(req_dir)
        impact_payload = {
            "status": impact_result.get("status", "unknown"),
            "metrics": impact_result.get("metrics") or {},
            "issues": impact_result.get("issues") or [],
            "advisories": impact_result.get("advisories") or [],
        }
        if impact_result.get("skipped"):
            lines.append("  · 目录内没有代码评审资产，跳过")
        else:
            impact_ok = impact_result["status"] == "ready"
            lines.append(f"  status: {impact_result['status']}")
            lines.append(
                f"  metrics: {json.dumps(impact_result['metrics'], ensure_ascii=False)}"
            )
            for issue in impact_result["issues"]:
                lines.append(f"  {sym['fail']} [{issue['kind']}] {issue['message']}")
                for item in issue.get("items") or []:
                    lines.append(f"      - {item}")
            for advisory in impact_result.get("advisories") or []:
                lines.append(f"  {sym['warn']} [{advisory['kind']}] {advisory['message']}")
                for item in advisory.get("items") or []:
                    lines.append(f"      - {item}")
            if impact_ok:
                lines.append(f"  {sym['pass']} 变更影响、风险与测试建议完整（无阻断项）")

    lines.append("")
    lines.append("=== 自动化门禁 ===")
    automation_ok = True
    automation_payload = {"status": "unknown", "metrics": {}, "issues": [], "advisories": []}
    automation_gate = load_automation_gate()
    if automation_gate is None:
        automation_ok = False
        lines.append(f"  {sym['fail']} 无法加载 automation_gate.py")
    else:
        automation_result = automation_gate.evaluate_automation(req_dir)
        automation_payload = {
            "status": automation_result.get("status", "unknown"),
            "metrics": automation_result.get("metrics") or {},
            "issues": automation_result.get("issues") or [],
            "advisories": automation_result.get("advisories") or [],
        }
        if automation_result.get("skipped"):
            lines.append("  · 目录内没有自动化产物，跳过")
        else:
            automation_ok = automation_result["status"] == "ready"
            lines.append(f"  status: {automation_result['status']}")
            lines.append(
                f"  metrics: {json.dumps(automation_result['metrics'], ensure_ascii=False)}"
            )
            for issue in automation_result["issues"]:
                lines.append(f"  {sym['fail']} [{issue['kind']}] {issue['message']}")
                for item in issue.get("items") or []:
                    lines.append(f"      - {item}")
            for advisory in automation_result.get("advisories") or []:
                lines.append(f"  {sym['warn']} [{advisory['kind']}] {advisory['message']}")
                for item in advisory.get("items") or []:
                    lines.append(f"      - {item}")
            if automation_ok:
                lines.append(f"  {sym['pass']} 编译与执行结论自洽（无阻断项）")

    return {
        "ok": schema_ok and gate_ok and testcase_ok and review_ok and impact_ok and automation_ok,
        "reqDir": str(req_dir),
        "schema": {"ok": schema_ok, "assetsSeen": seen_assets},
        "gate": gate_payload,
        "testcaseGate": testcase_payload,
        "reviewGate": review_payload,
        "impactGate": impact_payload,
        "automationGate": automation_payload,
        "lines": lines,
    }


def validate_requirement_dir(req_dir, schema_name=None, ascii_mode=False):
    """向后兼容入口：返回 (ok, lines)。"""
    result = validate_requirement_dir_result(req_dir, schema_name=schema_name, ascii_mode=ascii_mode)
    return result["ok"], result["lines"]


def validate_claim_constraints(asset):
    """Apply claim rules that Draft 7 cannot express across array item values."""
    claims = asset.get("claims")
    if not isinstance(claims, list):
        return []

    errors = []
    for index, claim in enumerate(claims):
        if not isinstance(claim, dict) or claim.get("classification") != "conflict":
            continue
        sources = {
            str(item.get("source"))
            for item in claim.get("evidence") or []
            if isinstance(item, dict) and item.get("source")
        }
        if len(sources) < 2:
            errors.append(
                f"claims/{index}/evidence: conflict claim requires at least two distinct source refs"
            )
    return errors


def validate_asset(path, schema_name=None, ascii_mode=False):
    """校验单个资产文件。返回 (ok: bool, messages: list[str])。"""
    sym = _symbols(ascii_mode)
    path = Path(path)
    try:
        asset = load_yaml(path)
    except yaml.YAMLError as e:
        return False, [f"{path}: YAML 解析失败：{e}"]

    if not isinstance(asset, dict):
        return False, [f"{path}: 资产不是对象（dict），无法校验"]

    schema_path = None
    asset_id = asset.get("id")

    if schema_name:
        schema_path = load_schema_by_name(schema_name)
        if schema_path is None:
            available = sorted(p.name.replace(".schema.json", "") for p in (ROOT / r for r in PREFIX_TO_SCHEMA.values()))
            return False, [f"未找到 schema 名：{schema_name!r}（可选：{', '.join(available)}）"]
    else:
        if not asset_id:
            return False, [f"{path}: 资产缺少 id 字段，无法推断 schema"]
        schema_path = resolve_schema_path(asset_id)
        if schema_path is None:
            return False, [f"{path}: 无法由 id={asset_id!r} 推断 schema（支持前缀：{', '.join(PREFIX_TO_SCHEMA)}）"]

    schema = json.load(open(schema_path, encoding="utf-8"))
    validator = jsonschema.Draft7Validator(schema)
    errors = sorted(validator.iter_errors(asset), key=lambda e: list(e.path))

    label = asset_id or path.name
    claim_errors = validate_claim_constraints(asset) if not errors else []
    if claim_errors:
        return False, [f"{label} {sym['fail']} claim 约束失败：", *[f"    - {item}" for item in claim_errors]]

    if not errors:
        messages = [f"{label} {sym['pass']} 通过 {schema_path.name}"]
        if isinstance(asset.get("claims"), list):
            semantic = load_semantic_validator()
            if semantic is not None:
                conflicts = semantic.detect_conflicts(asset)
                messages.append(f"  语义检查：发现 {len(conflicts)} 个未解决冲突（不阻断 schema 交付）")
        return True, messages

    msgs = [f"{label} {sym['fail']} 校验失败（{schema_path.name}），共 {len(errors)} 处："]
    for e in errors:
        loc = "/".join(str(p) for p in e.path) or "<root>"
        msgs.append(f"    - {loc}: {e.message}")
    return False, msgs


def main():
    parser = argparse.ArgumentParser(description="按各工具目录 schema/ 校验测试资产 YAML")
    parser.add_argument("paths", nargs="*", help="资产 YAML 文件路径")
    parser.add_argument("--dir", help="递归校验目录下所有 .yaml/.yml（跳过无法推断 schema 的文件）")
    parser.add_argument("--schema", help="显式指定 schema 名（如 testcase），覆盖按 id 自动推断")
    parser.add_argument("--req-dir", help="需求目录：schema 与交付质量硬门禁的统一入口")
    parser.add_argument("--json", action="store_true", help="机器可读 JSON 输出（stdout 仅 JSON）")
    parser.add_argument("--ascii", action="store_true", help="使用 ASCII 符号，兼容 GBK 控制台")
    args = parser.parse_args()

    # --ascii 面向 GBK 控制台：保留原生编码（中文不乱码），只关掉崩溃风险；
    # 否则尝试切 UTF-8，失败时自动降级 ASCII。
    if args.ascii:
        _configure_safe_output()
        ascii_mode = True
    else:
        ascii_mode = not _configure_utf8_output()

    if args.req_dir:
        result = validate_requirement_dir_result(
            args.req_dir, schema_name=args.schema, ascii_mode=ascii_mode
        )
        if args.json:
            print(json.dumps(result, ensure_ascii=False, indent=2))
        else:
            for line in result["lines"]:
                print(line)
        return 0 if result["ok"] else 1

    targets = [Path(p) for p in args.paths]
    strict = bool(args.paths)  # 显式指定文件 = 严格模式
    if args.dir:
        d = Path(args.dir)
        found = sorted(list(d.rglob("*.yaml")) + list(d.rglob("*.yml")))
        targets += found

    if not targets:
        if args.json:
            print(json.dumps(
                {
                    "ok": False,
                    "command": "validate",
                    "error": {"code": "INVALID_ARGUMENT", "message": "未指定校验目标（paths 或 --dir）"},
                },
                ensure_ascii=False,
                indent=2,
            ))
        else:
            parser.print_help()
        return 2

    all_ok = True
    entries = []
    for t in targets:
        ok, msgs = validate_asset(t, schema_name=args.schema, ascii_mode=ascii_mode)
        # 目录宽松模式：跳过无法推断 schema 的非资产文件（如 manifest.yaml）
        if not ok and not strict and any("无法推断 schema" in m or "缺少 id 字段" in m for m in msgs):
            entries.append({"path": str(t), "ok": True, "skipped": True, "messages": []})
            continue
        all_ok = all_ok and ok
        entries.append({"path": str(t), "ok": ok, "skipped": False, "messages": msgs})

    if args.json:
        print(json.dumps(
            {"ok": all_ok, "command": "validate", "entries": entries},
            ensure_ascii=False,
            indent=2,
        ))
    else:
        for entry in entries:
            if entry["skipped"]:
                print(f"  - 跳过（非资产）：{entry['path']}")
                continue
            for m in entry["messages"]:
                print(m)
            print()

    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
