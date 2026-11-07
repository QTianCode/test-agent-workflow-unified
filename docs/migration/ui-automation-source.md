# UI Automation Internalization Source Note

## Source

The internal UI runtime was copied from:

```text
D:\ui-auto-agent
```

Source snapshot:

```text
branch: master
commit: f1bdf79d0cf2d00341c934665d0abf68301ad477
```

## Migrated package closure

The copied workspace includes the internal package closure needed by the Harness:

```text
agent-skill
automation-script
driver-contract
fixtures
harness
locator-resolver
mcp-client
mcp-server
observability
security-policy
session-store
web-driver
```

`benchmarks` and `cli` are retained as source packages for now but are not part of the
default workflow execution path.

## License note

The source root `package.json` declares `"license": "MIT"`.
No separate `LICENSE`, `NOTICE`, or `COPYING` file was present in the tracked source
file list at migration time. This fact must be resolved before publishing the unified
project outside the current organization.

Until that review is complete:

- preserve the source package metadata;
- keep the source commit and path in this note;
- do not claim external redistribution clearance;
- do not copy `node_modules`, credentials, reports, or local runtime state.

## Runtime boundary

The unified project must import the internal packages from
`app/ui_automation/packages/`. It must not resolve packages from `D:\ui-auto-agent`,
an external MCP server path, or a user-level Skill directory.
