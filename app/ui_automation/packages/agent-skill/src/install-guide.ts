/**
 * L3: 独立 Markdown 安装说明，仓库 docs/agent-skill.md 同步。
 * 设计文档 §10：所有客户端可用，手动粘贴到 system prompt。
 */
export const INSTALL_GUIDE = `# ui-auto-agent Installation Guide

## Install Internal UI Runtime

\`\`\`bash
cd <unified-project>/app/ui_automation
pnpm install
pnpm build
\`\`\`

## Configure MCP Client

Add to your MCP client config (e.g. Claude Desktop \`claude_desktop_config.json\`):

\`\`\`json
{
  "mcpServers": {
    "ui-auto-agent": {
      "command": "node",
      "args": ["<unified-project>/app/ui_automation/packages/mcp-server/dist/src/index.js"],
      "env": {
        "URL_ALLOWLIST": "localhost"
      }
    }
  }
}
\`\`\`

## Skill Loading (by client capability)

| Layer | Carrier | Client support |
|---|---|---|
| L1 | MCP \`instructions\` field | MCP protocol path implemented; client-specific verification required |
| L2 | MCP \`resources\` readable | MCP resource path implemented; client-specific verification required |
| L3 | Standalone Markdown (this file) | All clients (manual paste to system prompt) |

## Client Compatibility Matrix

| Client | instructions | resources | Status |
|---|---|---|---|
| Claude Desktop | 未验证 | 未验证 | 客户端未安装于当前环境 |
| Cursor | 未验证 | 未验证 | 客户端未安装于当前环境 |
| ZCode | 未验证 | 未验证 | 客户端未安装于当前环境 |
| Cline | 未验证 | 未验证 | 客户端未安装于当前环境 |

> 当前仓库已通过 MCP in-memory client 验证；上述桌面客户端需要在各自安装环境中补做运行验证。
`;
