/**
 * L2: 完整 skill Markdown，通过 MCP resources 读取。
 * 设计文档 §10：支持 resources 读取的客户端可用。
 */
export const SKILL_RESOURCE_URI = "skill://ui-auto-agent/guide";

export const SKILL_RESOURCE_MARKDOWN = `# ui-auto-agent Skill Guide

## Product Boundary

ui-auto-agent is a Web automation **Harness Core**, not an MCP tool collection. The core workflow is **Case → FlowRun → Report**, with retry, vision fallback, evidence, and safety decisions owned by the Harness.

- The **MCP adapter** exposes Harness capabilities to Agents.
- The **CLI adapter** runs the same Cases and produces the same reports without starting MCP.
- Case templates are local Harness assets; adapters only call the shared CaseStore APIs.

## Harness Protocol

- Run **environment preflight** first. It is read-only and must report missing dependencies plus an install plan.
- The preflight response must include \`workspaceRoot\`, per-check \`checks\`, \`checkedPaths\` (including Playwright package, browser, and dist paths), and \`installCommands\`; npm package, Chromium binary, and compiled dist are separate evidence.
- Playwright is workspace-scoped under \`packages/web-driver\`. On Windows check \`%LOCALAPPDATA%\\ms-playwright\` (or \`PLAYWRIGHT_BROWSERS_PATH\`); do not infer absence from root \`require.resolve("playwright")\` or \`~/.cache/ms-playwright\` alone.
- Read-only package verification is \`pnpm --filter @ui-auto-agent/web-driver exec playwright --version\`; a successful version check does not prove Chromium is installed.
- Distinguish \`needs-install\`, \`needs-browser\`, and \`needs-build\`; only run the corresponding \`pnpm install\`, \`pnpm --filter @ui-auto-agent/web-driver exec playwright install chromium\`, or \`pnpm build\` after explicit confirmation.
- If CLI \`doctor\` and MCP \`get_feature_menu\` disagree, compare their resolved \`workspaceRoot\` and \`checkedPaths\`; fix MCP cwd/root resolution before installing.
- Require **explicit installation confirmation** before running any workspace-mutating install command.
- If the status is \`CROSS_VOLUME_PNPM_STORE\`, configure \`.npmrc\` with a same-drive \`store-dir\`, then re-run preflight.
- After preflight is ready, call **get_feature_menu**, show the concise available feature menu and limitations, then wait for the user's choice.
- Perform **case selection** before structured automation and read the **flow report** after execution.
- **visual fallback** is allowed only through the configured Provider or an explicit Agent visual request; never guess coordinates without visual evidence.

## Work Loop

1. **get_capabilities** — check backend capabilities + supportedLocatorKinds first
2. **snapshot** — get page tree with refs + snapshotId
3. Use **ref** (with snapshotId) in Action calls
4. **assert** — verify result
5. Re-snapshot when page changes

> Prefer ref over re-describing elements each time.

## Page Context

- M1 single-page: \`pageId\` optional
- M1.1 multi-page: pass \`pageId\` explicitly for cross-page ops, else \`AMBIGUOUS_PAGE\`

## ref Version Rule

- New snapshot invalidates old refs on the same page
- \`STALE_REF\` → re-snapshot
- Actions do NOT create new \`snapshotId\`; call \`snapshot\` explicitly for new ref table

## Failure Recovery

| Error | Action |
|---|---|
| \`STALE_REF\` | Re-snapshot |
| \`AMBIGUOUS_LOCATOR\` | Pick from candidates |
| \`NOT_FOUND\` | Try different locator kind |
| \`AMBIGUOUS_PAGE\` | Pass \`pageId\` or \`list_pages\` |
| \`UNAUTHORIZED\` | Configure authorization per hint |
| \`visual_required\` | Read \`get_visual_request\`, validate evidence and viewport, then submit a candidate; never guess coordinates |
| \`blocked\` | Report missing capability and stop; do not replay uncertain side effects |

## M2 Record, Optimize, Replay

- **start_recording** / **stop_recording** capture manual events and compile a canonical script with locator candidates and warnings.
- **get_script** reads \`script://{scriptId}\`; do not save snapshot refs, passwords, or raw secret values.
- Optimize outside the server, then call **save_script** with \`source=ai-optimized\`, a new \`id\`, \`metadata.parentScriptId\`, and diff metadata. Original scripts remain immutable.
- **replay_script** injects \`inputs\` and executes the script in a fresh isolated session; inspect per-step status and trace evidence before publishing.

## CSV Batches and Visual Fallback

- Use \`batch run\` or \`start_batch\` with local CSV input. Runs are serial by default and continue after failed rows.
- Secret CSV values are runtime-only and must not be copied into reports, traces, screenshots, or visual requests.
- When a flow returns \`visual_required\`, read \`get_visual_request\`, validate the screenshot and viewport, then call \`submit_visual_candidate\` with explicit confirmation for risky actions.
- Never replay an uncertain side effect when no driver continuation is available.
- If the built-in vision model is not configured, remind the user during preflight. If structured locating later needs vision and neither the built-in model nor the host Agent has vision, explain that the user must configure a vision model or switch to a vision-capable Agent before retrying.

## Waiting

- No sleep; rely on Playwright auto-wait
- Use \`wait\` only for condition-based waiting (locator-visible, text, url, page-count)

## Locator Kinds

- **Core** (all drivers): \`ref\`, \`coord\`
- **ARIA** (Web native): \`role\`, \`text\`, \`label\`
- **Web extension**: \`css\`, \`xpath\`, \`testId\` (desktop/mobile may not support → \`UNSUPPORTED_CAPABILITY\`)
- \`nl\` (natural language): M1.5 reserved, returns \`UNSUPPORTED_CAPABILITY\` in M1
- **Case definitions** accept \`role\`, \`text\`, \`label\`, \`menuItem\`, \`css\`, \`xpath\`, \`testId\`, \`frame\`, \`coord\`. \`ref\` is a runtime snapshot product and cannot be authored statically.
- There is no \`link\` kind — write a link target as \`{kind: role, role: link, name: ...}\`. An unsupported kind returns \`UNSUPPORTED_CAPABILITY\` and is blocked by dry-run before execution.

## URL Assertions

- \`assert {kind: url}\` defaults to \`match: exact\` (full equality). A landing page carrying dynamic query parameters (e.g. \`?page_id=42\`) fails an exact assertion.
- Use \`match: contains\` for a substring, or \`match: glob\` for wildcards (\`**\` crosses path segments, \`*\` does not cross \`/\`). \`glob\` aligns with \`wait {type: url}\`.
- dry-run warns (\`URL_ASSERTION_EXACT_RISK\`) when an exact url assertion carries query parameters or wildcards without an explicit match mode.
- Failed assertions report \`expected\` and \`actual\` in the flow report, so a URL mismatch is visible without re-running.

## Example Trace: Login + Submit

\`\`\`
1. create_session → session_id
2. navigate(session_id, url)
3. snapshot(session_id) → snapshotId, ref:inp-1, ref:inp-2, ref:btn-1
4. type(session_id, {kind:ref, ref:inp-1, snapshotId}, "demauser")
5. type(session_id, {kind:ref, ref:inp-2, snapshotId}, "demopass")
6. click(session_id, {kind:ref, ref:btn-1, snapshotId})
7. assert(session_id, {kind:url, expected:".../home"})
8. close_session(session_id)
\`\`\`

## Security

- \`navigate\` only allows http/https
- Private/loopback/reserved hosts rejected unless in \`URL_ALLOWLIST\`
- Subrequests not covered by navigate policy in M1
- CDP attach disabled in M1 (M1.1 with explicit authorization)
`;
