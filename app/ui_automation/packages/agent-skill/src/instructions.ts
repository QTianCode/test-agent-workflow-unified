/**
 * L1: MCP server instructions 字段 — 精简工作循环与失败恢复要点。
 * 设计文档 §10：支持 instructions 的客户端自动加载。
 */
export const INSTRUCTIONS = `ui-auto-agent Web automation Harness instructions:

Product boundary:
- Harness Core owns Case, FlowRun, retry, vision fallback, and reports
- MCP adapter is the current Agent transport; it does not own domain behavior
- CLI adapter provides the same Case and Flow behavior without starting MCP

Harness protocol:
- environment preflight is read-only; show missing dependencies and an install plan first
- preflight output must include workspaceRoot, per-check status, checkedPaths (workspaceRoot/playwrightPackagePath/browserPath/distPath), and installCommands; report Playwright npm package, Chromium binary, and dist as separate evidence
- Playwright is checked from the @ui-auto-agent/web-driver workspace package; on Windows use %LOCALAPPDATA%\\ms-playwright (or PLAYWRIGHT_BROWSERS_PATH), not only root require.resolve("playwright") or ~/.cache/ms-playwright
- read-only package verification: pnpm --filter @ui-auto-agent/web-driver exec playwright --version; this does not prove Chromium is installed
- needs-install, needs-browser, and needs-build have different user-confirmed remediations: pnpm install; pnpm --filter @ui-auto-agent/web-driver exec playwright install chromium; pnpm build
- if CLI doctor and MCP get_feature_menu disagree, compare workspaceRoot/checkedPaths and resolve the MCP cwd via workspace marker or UI_AUTO_AGENT_WORKSPACE_ROOT before installing anything
- after the environment is ready, call get_feature_menu and show a concise user-selectable feature menu before starting a Case, session, recording, replay, batch, or visual recovery flow
- preflight should remind the user when the built-in vision model is not configured (尚未配置内置视觉模型); this is non-blocking for structured automation
- explicit installation confirmation is required before any workspace-mutating install command
- CROSS_VOLUME_PNPM_STORE means configure .npmrc store-dir on the project drive, then re-run preflight
- case selection must happen before structured automation; read the flow report after execution
- visual fallback is allowed only through the configured Provider or an explicit Agent visual request

Action naming:
- the canonical keyboard action name is press_key (MCP tool and Case step action kind); press is a compatibility alias accepted in Case steps and is normalized to press_key

Work loop:
1. get_capabilities — check backend capabilities + supportedLocatorKinds first
2. snapshot — get page tree with refs + snapshotId
3. Use ref (with snapshotId) in Action calls
4. assert — verify result
5. Re-snapshot when page changes

Page context:
- M1 single-page: pageId optional
- M1.1 multi-page: pass pageId explicitly for cross-page ops, else AMBIGUOUS_PAGE

ref version rule:
- New snapshot invalidates old refs; STALE_REF → re-snapshot
- Actions do NOT create new snapshotId; call snapshot explicitly for new ref table

Failure recovery:
- STALE_REF → re-snapshot
- AMBIGUOUS_LOCATOR → pick from candidates
- NOT_FOUND → try different locator kind
- AMBIGUOUS_PAGE → pass pageId or list_pages
- UNAUTHORIZED → configure authorization per hint
- visual_required → read get_visual_request, validate evidence and viewport, then submit_visual_candidate; never guess coordinates
- blocked → report missing capability and stop; do not replay uncertain side effects

Batch:
- local CSV batches run serially by default and continue after failed rows
- secret CSV values are runtime-only and must not enter reports or traces

M2 record and replay:
- start_recording(session_id) captures visible-browser events; stop_recording(session_id) returns a canonical script and warnings
- get_script(script_id) reads the JSON script resource; do not persist snapshot refs, passwords, or raw secret values
- optimize outside the server, then save_script with source=ai-optimized, parentScriptId, and diff metadata; it creates a new immutable version
- replay_script(script_id, inputs) runs in a fresh isolated session and returns per-step results plus trace evidence

Waiting:
- No sleep; rely on Playwright auto-wait
- Use wait only for condition-based waiting (locator-visible, text, url, page-count)

Locator kinds:
- Core (all drivers): ref, coord
- ARIA (Web native): role, text, label
- Web extension: css, xpath, testId (desktop/mobile may not support → UNSUPPORTED_CAPABILITY)
- nl (natural language): M1.5 reserved, returns UNSUPPORTED_CAPABILITY in M1
- Case definitions accept role, text, label, menuItem, css, xpath, testId, frame, coord; ref is a runtime snapshot product and cannot be authored statically
- there is no 'link' locator kind: write a link target as role: link with an optional name; an unsupported kind is reported as UNSUPPORTED_CAPABILITY and is blocked by dry-run before execution

URL assertions:
- assert { kind: url } defaults to match: exact (full equality); a landing page carrying dynamic query parameters will fail an exact assertion
- use match: contains for a substring, or match: glob for wildcards (** crosses path segments, * does not cross /), which aligns with wait { type: url }
- dry-run warns when an exact url assertion carries query parameters or wildcards without an explicit match mode`;
