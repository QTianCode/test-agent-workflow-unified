"""CLI 契约：用法错误统一退出码 2；JSON 模式 stdout 纯净；ASCII 模式 GBK 安全。"""
from __future__ import annotations

import json
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT_ROOT))

from app.workflow.compat import cli, demo  # noqa: E402
from app.workflow.compat.errors import EXIT_USAGE  # noqa: E402
from app.workflow.compat.output import configure_safe_output, configure_utf8_output  # noqa: E402

MISSING_REQ = "requirements/REQ-DOES-NOT-EXIST"

# 仓库自带的示例需求目录（**已入库**，任何 checkout 都有）。
# 不要指向 requirements/REQ-0xx 下其它目录：它们被 .gitignore 排除，
# 干净 checkout 上并不存在，会让测试变成隐性的环境依赖。
TRACKED_REQ = "requirements/REQ-001-example"


class _RecordingStream:
    """记录 reconfigure 实参，用于断言编码策略而不依赖真实控制台。"""

    def __init__(self) -> None:
        self.calls: list[dict] = []

    def reconfigure(self, **kwargs) -> None:
        self.calls.append(kwargs)

    def write(self, _text: str) -> int:
        return 0

    def flush(self) -> None:
        pass


def test_ascii_mode_keeps_native_encoding_and_only_disables_crash():
    """--ascii 不得改编码（否则 GBK 控制台中文乱码），只关掉崩溃风险。"""
    safe = _RecordingStream()
    configure_safe_output(stdout=safe, stderr=_RecordingStream())
    assert safe.calls == [{"errors": "replace"}]

    utf8 = _RecordingStream()
    configure_utf8_output(stdout=utf8, stderr=_RecordingStream())
    assert utf8.calls == [{"encoding": "utf-8", "errors": "replace"}]


def _json_of(capsys) -> dict:
    return json.loads(capsys.readouterr().out)


def _ready_requirement(tmp_path: Path) -> Path:
    """现场生成一个能过 schema 与交付质量门禁的需求目录。

    直接用 Demo 生成器：它本来就是"最小但完整且过门禁"的样例。
    这样 CLI 测试不再依赖任何本地生成、不入库的真实资产。
    """
    target = tmp_path / "REQ-READY"
    demo.materialize_demo(target, mode="offline")
    return target


def _blocked_requirement(tmp_path: Path) -> Path:
    """构造"有资产、但既无页面清单也无 claim"的目录：门禁应判 source_missing。

    这是"抓取/归一化失败被静默降级"的形态，必须阻断。
    """
    target = tmp_path / "REQ-BLOCKED"
    requirement_dir = target / "requirement"
    requirement_dir.mkdir(parents=True)
    (requirement_dir / "REQ-901-门禁阻断.yaml").write_text(
        "schemaVersion: testassets.v1\n"
        "id: REQ-901\n"
        "title: 门禁阻断样例\n"
        "summary: 只有资产、没有页面清单与 claim，门禁应判 source_missing。\n"
        "acceptance:\n"
        "  - 页面清单缺失时必须阻断交付\n"
        "source:\n"
        "  kind: html\n"
        "  path: source/missing.html\n",
        encoding="utf-8",
    )
    return target


def test_empty_command_is_a_usage_error(capsys):
    code = cli.main(["--json"])
    assert code == EXIT_USAGE
    payload = _json_of(capsys)
    assert payload["ok"] is False
    assert payload["error"]["code"] == "UNKNOWN_COMMAND"


def test_unknown_command_is_a_usage_error(capsys):
    code = cli.main(["nope", "--json"])
    assert code == EXIT_USAGE
    assert _json_of(capsys)["error"]["code"] == "INVALID_ARGUMENT"


def test_missing_req_dir_argument_is_a_usage_error(capsys):
    code = cli.main(["validate", "--json"])
    assert code == EXIT_USAGE
    assert _json_of(capsys)["error"]["code"] == "INVALID_ARGUMENT"


def test_approve_requires_stage(capsys):
    code = cli.main(["approve", TRACKED_REQ, "--json"])
    assert code == EXIT_USAGE
    assert _json_of(capsys)["error"]["code"] == "INVALID_ARGUMENT"


def test_reject_requires_reason(capsys):
    code = cli.main(["reject", TRACKED_REQ, "--stage", "testcase_generation", "--json"])
    assert code == EXIT_USAGE
    assert _json_of(capsys)["error"]["code"] == "INVALID_ARGUMENT"


def test_global_flag_position_does_not_matter(capsys):
    """`workflow --json validate X` 与 `workflow validate X --json` 必须等价。"""
    before = cli.main(["--json", "validate", MISSING_REQ])
    payload_before = _json_of(capsys)
    after = cli.main(["validate", MISSING_REQ, "--json"])
    payload_after = _json_of(capsys)

    assert before == after == EXIT_USAGE
    assert payload_before == payload_after


def test_missing_req_dir_path_reports_structured_error(capsys):
    """路径不存在是参数错误，但必须是可执行的错误，而不是裸异常。"""
    code = cli.main(["validate", MISSING_REQ, "--json"])
    assert code == EXIT_USAGE
    payload = _json_of(capsys)
    assert payload["error"]["code"] == "REQ_DIR_NOT_FOUND"
    assert payload["error"]["suggestedActions"]


def test_json_mode_writes_only_json_to_stdout(capsys):
    """stdout 必须能被 ConvertFrom-Json 直接解析；人读信息不得混入。"""
    code = cli.main(["validate", MISSING_REQ, "--json"])
    captured = capsys.readouterr()

    payload = json.loads(captured.out)  # 有杂质会在此失败
    assert payload["error"]["code"] == "REQ_DIR_NOT_FOUND"
    assert code == EXIT_USAGE
    assert captured.err == ""


def test_ascii_mode_uses_ascii_symbols_and_stays_gbk_safe(capsys):
    code = cli.main(["validate", MISSING_REQ, "--ascii"])
    out = capsys.readouterr().out

    assert code == EXIT_USAGE
    assert "[FAIL]" in out
    assert "✗" not in out
    out.encode("gbk")  # GBK 控制台不再因符号崩溃


def test_human_mode_uses_unicode_symbols_and_shows_next_steps(capsys):
    code = cli.main(["validate", MISSING_REQ])
    out = capsys.readouterr().out

    assert code == EXIT_USAGE
    assert "✗" in out
    assert "影响：" in out
    assert "建议：" in out


def test_validate_command_reports_schema_and_gate_together(tmp_path, capsys):
    """同一入口必须同时输出 schema 结论与门禁结论，不能只报其一。"""
    req = _ready_requirement(tmp_path)

    code = cli.main(["validate", str(req), "--json"])
    payload = _json_of(capsys)

    assert payload["command"] == "validate"
    assert payload["schema"]["ok"] is True
    assert payload["gate"]["status"] == "ready"
    assert code == 0


def test_validate_command_surfaces_blocking_gate(tmp_path, capsys):
    req = _blocked_requirement(tmp_path)

    code = cli.main(["validate", str(req), "--json"])
    payload = _json_of(capsys)

    assert payload["ok"] is False
    assert payload["gate"]["status"] == "blocked"
    assert any(issue["kind"] == "source_missing" for issue in payload["gate"]["issues"])
    assert code == 1


def test_unimplemented_command_fails_loudly_instead_of_faking_success(monkeypatch, capsys):
    """占位命令必须显式失败（结构化错误 + 非零退出码），绝不能假装成功。

    注入占位处理器而非依赖"当前恰好还没实现"的命令，测试才不会随里程碑漂移。
    """
    from app.workflow.compat import commands

    monkeypatch.setitem(commands.HANDLERS, "demo", commands._not_implemented("demo"))
    code = cli.main(["demo", "--json"])
    payload = _json_of(capsys)

    assert payload["ok"] is False
    assert payload["error"]["code"] == "NOT_IMPLEMENTED"
    assert code != 0
