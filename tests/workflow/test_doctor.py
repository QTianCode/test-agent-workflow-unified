"""doctor / init 的注入式测试。

所有环境事实都通过 ``DoctorEnv`` 注入，因此可以稳定复现"Python 过旧、缺依赖、
CDP 不通、目录不可写、配置解析失败"等场景，不依赖运行测试的机器。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PROJECT_ROOT))

from app.workflow.compat import cli, doctor  # noqa: E402
from app.workflow.compat.errors import EXIT_BLOCKED, EXIT_OK  # noqa: E402


def make_env(tmp_path: Path, **overrides) -> doctor.DoctorEnv:
    """构造一个可控的 DoctorEnv；默认是"必需项全通过、没有任何外部能力"的机器。"""
    repo = tmp_path / "repo"
    repo.mkdir(parents=True, exist_ok=True)

    # apply_fixes 会从 config.example.yaml 生成模板，因此夹具也要提供它。
    example = repo / "config.example.yaml"
    if not example.exists():
        example.write_text("requirementsRoot: requirements\n", encoding="utf-8")

    config_path = overrides.get("config_path", repo / "config.yaml")
    config_exists = overrides.get("config_exists", True)
    config_error = overrides.get("config_error")
    config_data = overrides.get("config_data")

    if config_exists:
        config_path.parent.mkdir(parents=True, exist_ok=True)
        config_path.write_text(
            "# broken\n" if config_error else "uiAutoAgent: {}\n", encoding="utf-8"
        )

    requirements_root = overrides.get("requirements_root", repo / "requirements")
    if overrides.get("requirements_exists", False):
        requirements_root.mkdir(parents=True, exist_ok=True)

    modules = set(overrides.get("modules", ("yaml", "jsonschema")))
    which_map = overrides.get("which", {"node": "/usr/bin/node"})
    writable = overrides.get("writable", True)

    def load_config(path: Path):
        if not config_exists:
            return False, None, f"未找到 {path}"
        if config_error:
            return False, None, config_error
        return True, config_data or {}, None

    return doctor.DoctorEnv(
        repo_root=repo,
        config_path=config_path,
        requirements_root=requirements_root,
        python_version=overrides.get("python_version", (3, 10, 11)),
        module_available=lambda name: name in modules,
        which=lambda name: which_map.get(name),
        port_open=lambda port: overrides.get("port_open", False),
        writable=lambda path: writable,
        load_config=load_config,
        git_dirty=lambda root: overrides.get("git_dirty"),
        console_encoding=overrides.get("console_encoding", "utf-8"),
    )


def _check(report: dict, check_id: str) -> dict:
    for check in report["checks"]:
        if check["id"] == check_id:
            return check
    raise AssertionError(f"未找到检查项 {check_id}")


# ── 必需项 ────────────────────────────────────────────────────────────────────


def test_all_required_pass_without_any_external_capability(tmp_path):
    report = doctor.evaluate(make_env(tmp_path))

    assert report["ok"] is True
    assert report["availableModes"] == ["offline", "text", "validate"]
    assert sorted(report["unavailableCapabilities"]) == ["prd_fetch", "ui_automation", "vision"]
    assert report["summary"]["requiredFailed"] == []


def test_old_python_blocks_everything(tmp_path):
    report = doctor.evaluate(make_env(tmp_path, python_version=(3, 8, 18)))

    assert report["ok"] is False
    assert report["availableModes"] == []
    assert "python" in report["summary"]["requiredFailed"]
    assert _check(report, "python")["status"] == "fail"


def test_missing_required_python_dependency_blocks(tmp_path):
    report = doctor.evaluate(make_env(tmp_path, modules=("yaml",)))

    assert report["ok"] is False
    assert "jsonschema" in report["summary"]["requiredFailed"]
    assert "pip install -r requirements.txt" in _check(report, "jsonschema")["fix"]


def test_missing_requirements_root_is_still_degradable_when_creatable(tmp_path):
    report = doctor.evaluate(make_env(tmp_path, requirements_exists=False))

    check = _check(report, "requirements_root")
    assert check["status"] == "pass"
    assert check["fixable"] is True
    assert report["ok"] is True


def test_unwritable_repo_root_blocks(tmp_path):
    report = doctor.evaluate(make_env(tmp_path, writable=False))

    assert report["ok"] is False
    assert "repo_root" in report["summary"]["requiredFailed"]


# ── 可选能力：每一项都能独立降级 ──────────────────────────────────────────────


def test_missing_config_is_a_warning_not_a_blocker(tmp_path):
    report = doctor.evaluate(make_env(tmp_path, config_exists=False))

    assert report["ok"] is True
    config_check = _check(report, "config")
    assert config_check["status"] == "warn"
    assert config_check["fixable"] is True
    assert "config" in report["summary"]["optionalMissing"]


def test_invalid_config_reports_reason_without_blocking(tmp_path):
    report = doctor.evaluate(make_env(tmp_path, config_error="YAML 解析失败：bad indent"))

    assert report["ok"] is True
    check = _check(report, "config")
    assert check["status"] == "warn"
    assert "bad indent" in check["message"]


def test_prd_fetch_requires_node_and_cdp_together(tmp_path):
    node_only = doctor.evaluate(make_env(tmp_path, which={"node": "/usr/bin/node"}, port_open=False))
    assert "prd_fetch" in node_only["unavailableCapabilities"]

    both = doctor.evaluate(make_env(tmp_path, which={"node": "/usr/bin/node"}, port_open=True))
    assert "prd_fetch" in both["availableCapabilities"]


def test_vision_capability_follows_config_or_env(tmp_path, monkeypatch):
    without = doctor.evaluate(make_env(tmp_path))
    assert "vision" in without["unavailableCapabilities"]

    monkeypatch.setenv("DASHSCOPE_API_KEY", "fake-key")
    with_env = doctor.evaluate(
        make_env(tmp_path, config_data={"vision": {"apiKeyEnv": "DASHSCOPE_API_KEY"}})
    )
    assert "vision" in with_env["availableCapabilities"]


def test_ui_automation_mcp_requires_existing_entry_file(tmp_path):
    missing_entry = tmp_path / "not-there.js"
    report = doctor.evaluate(
        make_env(
            tmp_path,
            config_data={
                "uiAutoAgent": {
                    "mode": "mcp",
                    "mcp": {"command": "node", "args": [str(missing_entry)]},
                }
            },
        )
    )
    assert "ui_automation" in report["unavailableCapabilities"]
    assert _check(report, "ui_auto_agent")["status"] == "warn"

    entry = tmp_path / "server.js"
    entry.write_text("// stub", encoding="utf-8")
    ok_report = doctor.evaluate(
        make_env(
            tmp_path,
            config_data={
                "uiAutoAgent": {"mode": "mcp", "mcp": {"command": "node", "args": [str(entry)]}}
            },
        )
    )
    assert "ui_automation" in ok_report["availableCapabilities"]


def test_ui_automation_local_mode_requires_existing_workspace(tmp_path):
    report = doctor.evaluate(
        make_env(
            tmp_path,
            config_data={"uiAutoAgent": {"mode": "local", "workspaceRoot": str(tmp_path / "nope")}},
        )
    )
    assert "ui_automation" in report["unavailableCapabilities"]


# ── 建议项 ────────────────────────────────────────────────────────────────────


def test_dirty_git_is_advisory_only(tmp_path):
    report = doctor.evaluate(make_env(tmp_path, git_dirty=True))

    assert report["ok"] is True
    assert _check(report, "git")["status"] == "warn"
    assert "git" in report["summary"]["advisory"]


def test_non_utf8_console_suggests_ascii_mode(tmp_path):
    report = doctor.evaluate(make_env(tmp_path, console_encoding="cp936"))

    check = _check(report, "console_encoding")
    assert check["status"] == "warn"
    assert "--ascii" in check["fix"]


def test_report_lists_fixes_for_failed_checks(tmp_path):
    report = doctor.evaluate(make_env(tmp_path, python_version=(3, 8, 0)))
    lines = "\n".join(doctor.format_report(report, ascii_mode=True))

    assert "[FAIL]" in lines
    assert "修复：" in lines
    assert "必需项未通过" in lines


# ── --fix：只做低风险动作 ─────────────────────────────────────────────────────


def test_apply_fixes_creates_config_and_requirements_root(tmp_path):
    env = make_env(tmp_path, config_exists=False, requirements_exists=False)

    actions = doctor.apply_fixes(env)
    names = {a["action"] for a in actions}

    assert "create_config" in names
    assert "create_requirements_root" in names
    assert env.config_path.exists()
    assert env.requirements_root.is_dir()


def test_apply_fixes_never_overwrites_existing_config(tmp_path):
    env = make_env(tmp_path, config_exists=True)
    env.config_path.write_text("requirementsRoot: keep-me\n", encoding="utf-8")

    actions = doctor.apply_fixes(env)

    assert {a["action"] for a in actions} == {"create_requirements_root"}
    assert env.config_path.read_text(encoding="utf-8") == "requirementsRoot: keep-me\n"


# ── init ──────────────────────────────────────────────────────────────────────


def test_init_creates_config_from_template_without_overwriting(tmp_path):
    target = tmp_path / "config.yaml"

    created = doctor.init_config(target, repo_root=PROJECT_ROOT, interactive=False)
    assert created["action"] == "created"
    assert created["overwritten"] is False
    assert target.exists()
    assert "uiAutoAgent" in target.read_text(encoding="utf-8")

    target.write_text("requirementsRoot: mine\n", encoding="utf-8")
    again = doctor.init_config(target, repo_root=PROJECT_ROOT, interactive=False)

    assert again["action"] == "exists"
    assert again["overwritten"] is False
    assert target.read_text(encoding="utf-8") == "requirementsRoot: mine\n"


def test_init_reports_key_diff_against_template(tmp_path):
    target = tmp_path / "config.yaml"
    target.write_text("requirementsRoot: mine\n", encoding="utf-8")

    result = doctor.init_config(target, repo_root=PROJECT_ROOT, interactive=False)

    assert "uiAutoAgent" in result["missingKeys"]


def test_init_interactive_applies_answers(tmp_path):
    target = tmp_path / "config.yaml"
    answers = {"接入模式": "local", "需求根目录": "reqs", "浏览器": "edge"}
    asked: list[str] = []

    def prompt(question: str) -> str:
        asked.append(question)
        for keyword, value in answers.items():
            if keyword in question:
                return value
        return ""

    result = doctor.init_config(target, repo_root=PROJECT_ROOT, interactive=True, prompt=prompt)

    assert len(asked) == 3, "交互模式应逐项询问"
    assert result["overrides"] == {
        "uiAutoAgent.mode": "local",
        "requirementsRoot": "reqs",
        "prdFetch.browser": "edge",
    }
    text = target.read_text(encoding="utf-8")
    assert "mode: local" in text
    assert "requirementsRoot: reqs" in text
    assert "browser: edge" in text


def test_apply_overrides_skips_unknown_key():
    text, applied = doctor.apply_overrides("requirementsRoot: requirements\n", {"missing.key": "x"})

    assert applied == {}
    assert text == "requirementsRoot: requirements\n"


def test_apply_overrides_refuses_ambiguous_anchor():
    """锚点出现两次时必须拒绝改动，交给人工确认，而不是改错一行。"""
    ambiguous = "  mode: mcp\n  mode: mcp\n"

    text, applied = doctor.apply_overrides(ambiguous, {"uiAutoAgent.mode": "local"})

    assert applied == {}
    assert text == ambiguous


def test_apply_overrides_does_not_touch_comment_mentions():
    """注释里出现同名值不算命中，只有行首键才可替换。"""
    text = (
        "uiAutoAgent:\n"
        "  mode: mcp                      # mcp（推荐）| local（直连）\n"
    )

    new_text, applied = doctor.apply_overrides(text, {"uiAutoAgent.mode": "local"})

    assert applied == {"uiAutoAgent.mode": "local"}
    assert new_text == "uiAutoAgent:\n  mode: local                      # mcp（推荐）| local（直连）\n"


# ── CLI 集成 ──────────────────────────────────────────────────────────────────


def test_doctor_command_exit_code_matches_report(capsys):
    code = cli.main(["doctor", "--json"])
    payload = json.loads(capsys.readouterr().out)

    assert payload["command"] == "doctor"
    assert code == (EXIT_OK if payload["ok"] else EXIT_BLOCKED)
    assert "checks" in payload
    assert "unavailableCapabilities" in payload


def test_init_command_non_interactive_creates_config(tmp_path, capsys):
    target = tmp_path / "config.yaml"
    code = cli.main(["init", "--config", str(target), "--non-interactive", "--json"])
    payload = json.loads(capsys.readouterr().out)

    assert code == EXIT_OK
    assert payload["command"] == "init"
    assert payload["action"] == "created"
    assert payload["overwritten"] is False
    assert target.exists()


def test_doctor_fix_reports_actions_and_rechecks(tmp_path):
    """--fix 后必须重新求值，让用户看到修复是否生效。"""
    env = make_env(tmp_path, config_exists=False, requirements_exists=False)
    fixes = doctor.apply_fixes(env)
    report = doctor.evaluate(env)

    # 修复只解决"可创建"类问题，配置项仍在（模板内容尚未填写本机路径）。
    assert "create_config" in {f["action"] for f in fixes}
    assert _check(report, "requirements_root")["status"] == "pass"
