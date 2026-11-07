# Unified Test Agent Workflow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a standalone unified repository at `D:\test-agent-workflow-unified` that contains all five tools, supports Agent/CLI/Wizard entry points, keeps each tool independently callable, and preserves the current workflow's capabilities without requiring external source paths.

**Architecture:** Migrate deterministic Python logic and Agent guidance from `D:\auto-test-agent-workflow`, then bring the external code-review and UI automation implementations into internal modules behind stable service interfaces. Keep tool-level runs and reports immutable; create workflow-level runs only when the user explicitly composes tools. Store all business outputs under `requirements/`.

**Tech Stack:** Python 3.10+, PyYAML, jsonschema, pytest, Node.js, TypeScript/JavaScript, Playwright, Git, JSON Schema, YAML.

---

## Source and scope baseline

The source repository is `D:\auto-test-agent-workflow` at the start of implementation. It currently contains user changes in:

```text
1-prd-analysis/SKILL.md
1-prd-analysis/prd_fetch.py
1-prd-analysis/prd_normalize.py
1-prd-analysis/tests/test_offcanvas_images.py
```

These files must be copied or compared as source inputs, never reset or overwritten in place.

The UI automation source repository is expected at `D:\ui-auto-agent`, but its current branch, dirty state, license, and build outputs must be inspected before migration. The new repository must not depend on that path at runtime.

## Planned final boundaries

```text
D:\test-agent-workflow-unified\
├── app/                           # Python/Node application code
├── agent/                         # AI_GUIDE.md and five internal SKILL.md files
├── schemas/                       # canonical new asset schemas
├── requirements/                  # all business outputs and run records
├── tests/                         # unified tests
├── legacy/                        # compatibility readers/migration fixtures only
├── config.example.yaml
├── config.yaml                    # ignored local config
├── pyproject.toml
├── package.json
├── install.ps1
├── install.sh
├── README.md
└── PROJECT_STRUCTURE.md
```

The `legacy/` directory is not a copy of the old projects. It contains only explicit compatibility code, mapping tables, and test fixtures needed to read old assets.

### Task 1: Freeze source baselines and establish migration inventory

**Files:**
- Create: `D:\test-agent-workflow-unified\docs\migration\source-baseline.md`
- Create: `D:\test-agent-workflow-unified\docs\migration\capability-matrix.md`
- Test: `D:\test-agent-workflow-unified\tests\migration\test_source_inventory.py`

- [ ] **Step 1: Record source repository state**

Run:

```powershell
git -C D:\auto-test-agent-workflow worktree list --porcelain
git -C D:\auto-test-agent-workflow status --short --branch
git -C D:\auto-test-agent-workflow rev-parse HEAD
git -C D:\ui-auto-agent worktree list --porcelain
git -C D:\ui-auto-agent status --short --branch
git -C D:\ui-auto-agent rev-parse HEAD
```

Write the observed paths, branches, commits, dirty files, and source license locations into `docs/migration/source-baseline.md`.

- [ ] **Step 2: Create capability matrix**

List each current capability with its source file, target module, output, and verification command:

```text
prd normalize/fetch/facts/vision
testcase generation rules and schema
code review skill workflow
completeness review rules
case compiler
Harness/Driver/browser execution
workflow CLI/orchestrator/run store/report
redaction and attribution
```

Mark every capability as `migrate`, `reimplement`, `wrap-internal`, or `compatibility-only`.

- [ ] **Step 3: Add inventory regression test**

The test must assert that the capability matrix names all five tools, the three entry points, the new report layers, and the two former external dependencies. It must not assert exact external commit IDs as runtime requirements.

- [ ] **Step 4: Run the inventory test**

Run:

```powershell
python -m pytest -q tests/migration/test_source_inventory.py
```

Expected: PASS.

- [ ] **Step 5: Commit the baseline**

```powershell
git add docs/migration tests/migration
git commit -m "docs: freeze unified workflow migration baseline"
```

### Task 2: Create the installable project skeleton

**Files:**
- Create: `pyproject.toml`
- Create: `package.json`
- Create: `config.example.yaml`
- Create: `.gitignore`
- Create: `install.ps1`
- Create: `install.sh`
- Create: `app/__init__.py`
- Create: `app/workflow/__init__.py`
- Create: `tests/conftest.py`
- Test: `tests/integration/test_install_contract.py`

- [ ] **Step 1: Define the Python package**

Configure the package so `python -m workflow` is available from the repository root through a compatibility launcher, while internal imports use `app.workflow`. Pin Python to `>=3.10` and declare `PyYAML`, `jsonschema`, and `pytest` with a lock-generation command.

- [ ] **Step 2: Define Node scripts**

Add scripts for:

```text
build
test
lint
playwright:install
```

Keep Node dependencies local to this repository.

- [ ] **Step 3: Add configuration template**

The template may contain browser, model endpoint, and test-site settings. It must not contain secrets or an external source checkout path. The UI automation section must use an internal default root resolved from the project directory.

- [ ] **Step 4: Add install scripts**

`install.ps1` and `install.sh` must:

1. Check Python and Node versions;
2. Install locked Python dependencies;
3. Install locked Node dependencies;
4. Install Playwright browsers;
5. Create `requirements/`;
6. Create `config.yaml` from the template only when it does not exist;
7. Never overwrite an existing config or business output.

- [ ] **Step 5: Test the install contract without performing a real install**

Assert that scripts mention version checks, lockfiles, Playwright installation, config-preservation behavior, and do not mention `D:/ui-auto-agent` or `~/.workbuddy/skills`.

- [ ] **Step 6: Run the test**

```powershell
python -m pytest -q tests/integration/test_install_contract.py
```

Expected: PASS.

- [ ] **Step 7: Commit**

```powershell
git add pyproject.toml package.json config.example.yaml .gitignore install.ps1 install.sh app tests
git commit -m "build: add unified project installation skeleton"
```

### Task 3: Migrate the canonical asset model and requirements workspace

**Files:**
- Create: `app/assets/models.py`
- Create: `app/assets/store.py`
- Create: `app/assets/manifest.py`
- Create: `app/assets/migration.py`
- Create: `app/assets/redaction.py`
- Create: `schemas/requirement.schema.json`
- Create: `schemas/testcase.schema.json`
- Create: `schemas/review.schema.json`
- Create: `schemas/case.schema.json`
- Create: `schemas/coverage.schema.json`
- Create: `tests/unit/test_assets.py`
- Create: `tests/compatibility/test_legacy_assets.py`

- [ ] **Step 1: Write new asset model tests**

Cover:

```python
def test_asset_type_and_requirement_id_are_required(): ...
def test_asset_path_is_derived_from_requirement_and_type(): ...
def test_manifest_preserves_unknown_fields(): ...
def test_new_asset_does_not_require_legacy_prefix(): ...
```

- [ ] **Step 2: Implement the new asset model**

Use one stable `id`, a required `type`, a required `requirementId` for requirement-scoped assets, optional `legacyId`, and a source reference list. Do not encode type in the user-facing filename.

- [ ] **Step 3: Implement the requirements store**

Create and resolve:

```text
requirements/REQ-xxx/source
requirements/REQ-xxx/requirement
requirements/REQ-xxx/testcase
requirements/REQ-xxx/review
requirements/REQ-xxx/automation
requirements/REQ-xxx/coverage
requirements/REQ-xxx/runs
requirements/REQ-xxx/manifest.yaml
```

All writes must remain inside the selected requirements root.

- [ ] **Step 4: Add legacy readers**

Read current `TC-`, `IMP-`, `REV-`, and `COV-` files without mutating them. Map their prefixes and fields into the new `type`, `id`, `legacyId`, and `requirementId` fields.

- [ ] **Step 5: Add explicit migration**

Implement:

```powershell
python -m workflow migrate <REQ_DIR>
```

The command must write new-format copies, preserve original files, and record a migration event in `manifest.yaml`.

- [ ] **Step 6: Run asset tests**

```powershell
python -m pytest -q tests/unit/test_assets.py tests/compatibility/test_legacy_assets.py
```

Expected: PASS.

- [ ] **Step 7: Commit**

```powershell
git add app/assets schemas tests/unit tests/compatibility
git commit -m "feat: add unified asset model and legacy migration"
```

### Task 4: Migrate the run store, report layers, and status model

**Files:**
- Create: `app/workflow/run_store.py`
- Create: `app/workflow/reporting.py`
- Create: `app/workflow/status.py`
- Create: `tests/unit/test_run_reporting.py`
- Create: `tests/integration/test_partial_workflow_reports.py`

- [ ] **Step 1: Write report lifecycle tests**

Cover:

```python
def test_standalone_tool_run_writes_tool_report_only(): ...
def test_later_workflow_reuses_immutable_tool_run(): ...
def test_workflow_report_distinguishes_not_run_and_reused(): ...
def test_delivery_report_does_not_claim_unexecuted_stages(): ...
```

- [ ] **Step 2: Implement immutable ToolRun**

Persist `toolRunId`, tool name, invocation mode, inputs, outputs, status, evidence, and report path under:

```text
requirements/<REQ>/runs/tools/<tool>/<toolRunId>/
```

Standalone tool reports must remain unchanged after later workflow creation.

- [ ] **Step 3: Implement WorkflowRun**

Persist `workflowRunId`, selected tools, stage states, source ToolRuns, approvals, failures, and report path under:

```text
requirements/<REQ>/runs/workflows/<workflowRunId>/
```

Support `not_run`, `reused`, `blocked`, `skipped`, `passed`, `failed`, and `awaiting_review`.

- [ ] **Step 4: Implement report generation**

Generate:

```text
<tool>/tool-report.md
runs/tools/<tool>/<toolRunId>/REPORT.md
runs/workflows/<workflowRunId>/REPORT.md
DELIVERY.md
```

Only explicit workflow commands or an explicit report request may create `DELIVERY.md`.

- [ ] **Step 5: Run report tests**

```powershell
python -m pytest -q tests/unit/test_run_reporting.py tests/integration/test_partial_workflow_reports.py
```

Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
git add app/workflow tests/unit/test_run_reporting.py tests/integration/test_partial_workflow_reports.py
git commit -m "feat: separate tool runs from workflow reports"
```

### Task 5: Migrate Agent guidance and the unified service interface

**Files:**
- Create: `agent/AI_GUIDE.md`
- Create: `agent/skills/prd-analysis/SKILL.md`
- Create: `agent/skills/testcase-generation/SKILL.md`
- Create: `agent/skills/code-review/SKILL.md`
- Create: `agent/skills/completeness-review/SKILL.md`
- Create: `agent/skills/ui-automation/SKILL.md`
- Create: `app/workflow/service.py`
- Create: `tests/integration/test_agent_entry_contract.py`

- [ ] **Step 1: Copy and adapt the current guides**

Use the current `AI_GUIDE.md` and five tool `SKILL.md` files as source material. Preserve audit rules, approval gates, evidence limits, and Chinese user-facing reporting. Replace external paths and external ownership statements with internal module references.

- [ ] **Step 2: Define the service interface**

Implement one service entry point per tool:

```python
run_prd_analysis(request) -> ToolRunResult
run_testcase_generation(request) -> ToolRunResult
run_code_review(request) -> ToolRunResult
run_completeness_review(request) -> ToolRunResult
run_ui_automation(request) -> ToolRunResult
```

The service must accept both requirement-scoped and standalone inputs.

- [ ] **Step 3: Add Agent contract tests**

Assert that `agent/AI_GUIDE.md` identifies all five tools, standalone execution, partial workflows, report types, approval gates, and the new `requirements/` layout.

- [ ] **Step 4: Run tests**

```powershell
python -m pytest -q tests/integration/test_agent_entry_contract.py
```

Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add agent app/workflow/service.py tests/integration/test_agent_entry_contract.py
git commit -m "feat: add internal agent guidance and tool service interface"
```

### Task 6: Migrate tool 1 PRD analysis

**Files:**
- Create: `app/prd_analysis/`
- Create: `tests/integration/test_prd_analysis_compatibility.py`
- Source: `D:\auto-test-agent-workflow\1-prd-analysis\`

- [ ] **Step 1: Port deterministic parsers and gates**

Bring over `prd_fetch.py`, `prd_normalize.py`, `fact_model.py`, `semantic_validate.py`, `prd_gate.py`, and related tests into focused internal modules. Preserve current user changes, including off-canvas image handling.

- [ ] **Step 2: Port vision extraction behind a provider interface**

Keep the project-owned request normalization, schema validation, evidence handling, and quality gate. Model transport remains a configurable runtime provider; no API key is committed.

- [ ] **Step 3: Adapt output paths**

Write all requirement and UI assets into `requirements/<REQ>/requirement/`, source snapshots into `source/`, and run records through the ToolRun service.

- [ ] **Step 4: Run compatibility tests**

```powershell
python -m pytest -q tests/integration/test_prd_analysis_compatibility.py
```

Expected: PASS with fixture outputs matching the source behavior.

- [ ] **Step 5: Commit**

```powershell
git add app/prd_analysis tests/integration/test_prd_analysis_compatibility.py
git commit -m "feat: migrate PRD analysis into unified app"
```

### Task 7: Migrate tools 2 and 4

**Files:**
- Create: `app/testcase_generation/`
- Create: `app/completeness_review/`
- Create: `tests/integration/test_tool_2_4_compatibility.py`
- Source: `D:\auto-test-agent-workflow\2-testcase-gen\`
- Source: `D:\auto-test-agent-workflow\4-code-completeness\`

- [ ] **Step 1: Port tool 2 schemas, examples, and Agent rules**

Keep all scenario coverage requirements, semantic locator rules, risk fields, automation exemptions, and approval behavior.

- [ ] **Step 2: Port tool 4 review rules**

Keep testcase-to-code mapping, logic review, severity handling, supplemental suggestions, and source traceability.

- [ ] **Step 3: Implement independent inputs**

Tool 2 must accept a requirement asset, a standalone source requirement, or an explicitly supplied structured request. Tool 4 must accept existing testcases and a code repository without requiring tool 1 or tool 3.

- [ ] **Step 4: Implement related-asset references**

Use `requirementId`, `sourceAssetIds`, and `derivedFrom` to link tool 4 findings back to tool 2 assets without copying their contents.

- [ ] **Step 5: Run tests**

```powershell
python -m pytest -q tests/integration/test_tool_2_4_compatibility.py
```

Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
git add app/testcase_generation app/completeness_review tests/integration/test_tool_2_4_compatibility.py
git commit -m "feat: migrate testcase and completeness tools"
```

### Task 8: Internalize tool 3 code review

**Files:**
- Create: `app/code_review/`
- Create: `legacy/code_review/README.md`
- Create: `tests/integration/test_code_review_compatibility.py`
- Source: external `branch-diff-impact-review` Skill and current `3-code-review/SKILL.md`

- [ ] **Step 1: Confirm license and allowed source transfer**

Record the license and source provenance in `legacy/code_review/README.md`. Do not copy code if its license or user authorization does not permit redistribution; in that case, reimplement behavior from the documented contract.

- [ ] **Step 2: Implement internal diff review service**

Support base/head selection, diff classification, call-chain tracing, risk analysis, and test suggestions. The service must work without loading a user-level Skill path.

- [ ] **Step 3: Write the new review asset**

Write the result into `requirements/<REQ>/review/` with `type: code_review`, and preserve source refs, verification status, and legacy compatibility fields where needed.

- [ ] **Step 4: Run compatibility tests**

```powershell
python -m pytest -q tests/integration/test_code_review_compatibility.py
```

Expected: PASS against fixed repository fixtures.

- [ ] **Step 5: Commit**

```powershell
git add app/code_review legacy/code_review tests/integration/test_code_review_compatibility.py
git commit -m "feat: internalize code review capability"
```

### Task 9: Internalize tool 5 UI automation

**Files:**
- Create: `app/ui_automation/compiler/`
- Create: `app/ui_automation/harness/`
- Create: `app/ui_automation/driver/`
- Create: `app/ui_automation/browser/`
- Create: `app/ui_automation/locator/`
- Create: `app/ui_automation/protocol/`
- Create: `tests/contract/test_case_contract.py`
- Create: `tests/integration/test_ui_automation_internal.py`
- Source: `D:\auto-test-agent-workflow\5-ui-automation\`
- Source: `D:\ui-auto-agent\`

- [ ] **Step 1: Port the deterministic compiler first**

Move the current compiler and local schema tests into `app/ui_automation/compiler/`. Preserve case names, action/assertion mappings, `needs_review` behavior, URL checks, deterministic output, and compile reports.

- [ ] **Step 2: Define internal Harness interfaces**

Create stable interfaces for:

```python
validate_case(case)
dry_run_flow(case)
start_flow(case, inputs)
get_flow_report(run_id)
```

The internal implementation must own retries, assertions, evidence, frame state, failure attribution, and report archival.

- [ ] **Step 3: Port or reimplement Driver and Browser layers**

Move the relevant external Harness/Driver/Playwright code into internal modules after license and dependency review. Remove imports and path resolution that refer to `D:/ui-auto-agent`.

- [ ] **Step 4: Keep protocol as an adapter**

Implement the MCP server/client only as an optional adapter around the internal Harness. The default Workflow Service path must call the internal interfaces directly.

- [ ] **Step 5: Preserve COV and redaction behavior**

Write automation cases, execution evidence, reports, and coverage under the selected requirement directory. Reuse the centralized redaction implementation for URLs, credentials, tokens, phone numbers, and order identifiers.

- [ ] **Step 6: Run contract tests**

```powershell
python -m pytest -q tests/contract/test_case_contract.py
```

Expected: PASS without requiring `D:/ui-auto-agent`.

- [ ] **Step 7: Run internal UI integration tests**

```powershell
python -m pytest -q tests/integration/test_ui_automation_internal.py
```

Expected: fixture and local browser tests pass; real-site tests remain separately labeled.

- [ ] **Step 8: Commit**

```powershell
git add app/ui_automation tests/contract tests/integration
git commit -m "feat: internalize UI automation compiler and harness"
```

### Task 10: Add CLI, wizard, and compatibility command routing

**Files:**
- Create: `workflow/__main__.py`
- Create: `workflow/__init__.py`
- Create: `app/workflow/cli.py`
- Create: `app/workflow/wizard.py`
- Create: `tests/workflow/test_cli.py`
- Create: `tests/workflow/test_wizard.py`

- [ ] **Step 1: Add the compatibility launcher**

Make `python -m workflow` dispatch to `app.workflow.cli` without duplicating command logic.

- [ ] **Step 2: Preserve legacy commands**

Support the current commands:

```text
doctor
init
demo
validate
compile
status
run
approve
reject
resume
rerun
report
```

- [ ] **Step 3: Add standalone tool commands**

Add:

```text
analyze-prd
generate-testcases
review-code
review-completeness
automate-ui
migrate
```

Each command must create a ToolRun by default and must not implicitly create a WorkflowRun.

- [ ] **Step 4: Add interactive wizard**

The wizard must allow:

1. choosing a standalone tool;
2. choosing multiple tools;
3. selecting an existing `REQ-xxx`;
4. reusing a prior ToolRun;
5. pausing for approval;
6. generating a workflow report.

- [ ] **Step 5: Run command tests**

```powershell
python -m pytest -q tests/workflow/test_cli.py tests/workflow/test_wizard.py
```

Expected: PASS.

- [ ] **Step 6: Commit**

```powershell
git add workflow app/workflow tests/workflow
git commit -m "feat: add unified CLI and interactive wizard"
```

### Task 11: Update project documentation and project structure map

**Files:**
- Modify: `PROJECT_STRUCTURE.md`
- Create: `README.md`
- Create: `docs/usage/standalone-tool.md`
- Create: `docs/usage/partial-workflow.md`
- Create: `docs/usage/agent-mode.md`
- Create: `docs/compatibility/legacy-assets.md`
- Test: `tests/docs/test_documentation_contract.py`

- [ ] **Step 1: Document the three entry points**

Show one standalone command, one multi-tool workflow, one later continuation from a prior ToolRun, and one Agent interaction.

- [ ] **Step 2: Document report locations**

Explain:

```text
tool report:
requirements/<REQ>/runs/tools/<tool>/<toolRunId>/REPORT.md
workflow report:
requirements/<REQ>/runs/workflows/<workflowRunId>/REPORT.md
delivery report:
requirements/<REQ>/DELIVERY.md
```

- [ ] **Step 3: Document evidence boundaries**

Explicitly distinguish static inspection, offline execution, fixture UI execution, local browser execution, and real-site execution.

- [ ] **Step 4: Run documentation tests**

```powershell
python -m pytest -q tests/docs/test_documentation_contract.py
```

Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add PROJECT_STRUCTURE.md README.md docs/usage docs/compatibility tests/docs
git commit -m "docs: document unified usage and report lifecycle"
```

### Task 12: Run full verification and compare against the source project

**Files:**
- Create: `docs/verification/2026-11-07-migration-verification.md`
- Create: `tests/verification/test_no_external_source_dependency.py`

- [ ] **Step 1: Add dependency-boundary test**

Scan Python, JavaScript, YAML, Markdown, and scripts for runtime references to:

```text
D:/ui-auto-agent
~/.workbuddy/skills/branch-diff-impact-review
```

Allow those strings only in migration documentation explaining what was removed, not in runtime configuration or imports.

- [ ] **Step 2: Run unit and compatibility suites**

```powershell
python -m pytest -q tests/unit tests/compatibility tests/contract
```

Expected: PASS.

- [ ] **Step 3: Run workflow and integration suites**

```powershell
python -m pytest -q tests/workflow tests/integration
```

Expected: PASS, with real-site tests explicitly separated or skipped with a recorded reason.

- [ ] **Step 4: Run offline demo**

```powershell
python -m workflow demo --offline --output requirements/_verification/demo
python -m workflow validate requirements/_verification/demo
python -m workflow report requirements/_verification/demo
```

Expected: local outputs are created only under the selected requirements path, and UI execution is clearly marked not executed.

- [ ] **Step 5: Run standalone tool smoke tests**

Run one smoke test for each tool with fixture input and confirm each creates a ToolRun without requiring other tools.

- [ ] **Step 6: Run partial workflow smoke test**

Run tools 2, 4, and 5 against one fixture requirement. Confirm tool 2 can be reused, tool 4 and tool 5 reference the same asset version, and the workflow report distinguishes `reused`, `passed`, `blocked`, and `not_run`.

- [ ] **Step 7: Inspect final diff and write verification report**

Record commands, pass/skip results, dependency-boundary findings, asset compatibility results, and evidence limits in `docs/verification/2026-11-07-migration-verification.md`.

- [ ] **Step 8: Commit verification evidence**

```powershell
git add tests/verification docs/verification
git commit -m "test: verify unified workflow migration boundaries"
```

## Final completion gates

Before claiming the migration complete:

- `D:\auto-test-agent-workflow` remains unchanged by migration commands.
- No runtime code requires an external source checkout.
- All five tools can run independently.
- A later workflow can reuse an earlier standalone ToolRun without rewriting it.
- CLI, Wizard, and Agent call the same service layer.
- Old assets remain readable and can be explicitly migrated.
- Tool-level, workflow-level, and delivery-level reports are distinct.
- Offline and fixture evidence are not described as real-site UI proof.
- Full test output and known external runtime limitations are recorded.
