from pathlib import Path


CDP_PROXY = (
    Path(__file__).parents[2]
    / "app"
    / "prd_analysis"
    / "vendor"
    / "yuque-axure-fetch"
    / "scripts"
    / "cdp-proxy.mjs"
)


def test_cdp_discovery_keeps_legacy_endpoint_fallback() -> None:
    source = CDP_PROXY.read_text(encoding="utf-8")

    assert "const wsPath = cdpWsPath || lines[1] || null;" in source
    assert "if (ok) {" in source
    assert "return { port, wsPath: cdpWsPath || null, browser: BROWSER };" in source
