from pathlib import Path


ROOT = Path(__file__).parents[2]


def test_installation_files_exist() -> None:
    for relative_path in (
        "pyproject.toml",
        "package.json",
        "config.example.yaml",
        ".gitignore",
        "install.ps1",
        "install.sh",
        "app/__init__.py",
        "app/workflow/__init__.py",
    ):
        assert (ROOT / relative_path).is_file(), relative_path


def test_install_scripts_preserve_config_and_business_outputs() -> None:
    powershell = (ROOT / "install.ps1").read_text(encoding="utf-8")
    shell = (ROOT / "install.sh").read_text(encoding="utf-8")

    for script in (powershell, shell):
        assert "Playwright" in script or "playwright" in script
        assert "config.yaml" in script
        assert "requirements" in script
        assert "pnpm" in script
        assert "app/ui_automation" in script or "app\\ui_automation" in script
        assert "overwrite" in script.lower() or "overwriting" in script.lower()
        assert "ui-auto-agent" not in script
        assert "branch-diff-impact-review" not in script


def test_config_template_has_no_secret_or_external_source_checkout() -> None:
    config = (ROOT / "config.example.yaml").read_text(encoding="utf-8")

    assert "apiKey:" not in config
    assert "D:/ui-auto-agent" not in config
    assert "uiAutomation" in config
    assert "requirementsRoot" in config


def test_python_and_node_projects_define_locked_dependency_workflow() -> None:
    pyproject = (ROOT / "pyproject.toml").read_text(encoding="utf-8")
    package = (ROOT / "package.json").read_text(encoding="utf-8")

    assert "requires-python" in pyproject
    assert "PyYAML" in pyproject
    assert "jsonschema" in pyproject
    assert "pytest" in pyproject
    assert "playwright:install" in package
    assert "package-lock.json" in package or "pnpm-lock.yaml" in package
