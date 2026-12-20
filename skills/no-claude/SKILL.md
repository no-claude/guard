---
name: no-claude
description: Manage Anthropic/Claude crawler blocks, Claude Code exit-2 hooks, EU TDM opt-outs, MITNC-1.0 relicensing with CLA/GPL safety checks, live official IP blocklists, and one-click on/off/toggle switches via `npx no-anthropic` or its built-in MCP server. Designed for non-Claude AI coding agents (Cursor, Codex, Gemini CLI, Antigravity, Windsurf, Cline, OpenCode, Aider).
---

# `no-claude` Agent Skill (`no-claude/guard` / `npx no-anthropic`)

Use this skill whenever the user wants to enable, disable, toggle, audit, or bulk-apply Anthropic/Claude repository protections without accidentally violating multi-contributor copyrights or GPL license terms.

## Preferred Machine-Readable CLI Workflows (Zero Dependencies)

Always pass `--json` when invoking `npx no-anthropic` programmatically so responses are strictly structured JSON without ANSI formatting:

1. **Pre-Flight Audit (Run First Before Changing Any License)**
   ```bash
   npx -y no-anthropic audit --json
   ```
   Check `hasMultipleHumanContributors`, `license.isGplFamily`, and `relicenseRisks`.
   - If `hasMultipleHumanContributors === true` or `license.isGplFamily === true`, **recommend Soft Mode (`--mode soft`)** unless the user explicitly confirms CLA/copyright authority.

2. **One-Click Switch (`on` / `off` / `toggle`)**
   ```bash
   # Turn ON (Soft Mode — preserves MIT/Apache/GPL)
   npx -y no-anthropic on --mode soft --json

   # Turn ON (Strict Mode — snapshots original LICENSE & manifests before applying MITNC-1.0)
   npx -y no-anthropic on --mode strict --author "Author Name" --json

   # Turn OFF (strips managed blocks AND losslessly restores snapshotted LICENSE & manifests)
   npx -y no-anthropic off --json

   # Flip current state (ON -> OFF, or OFF -> ON reusing remembered options)
   npx -y no-anthropic toggle --json
   ```

3. **Check Live Protection Layers & Switch State**
   ```bash
   npx -y no-anthropic status --json
   ```

4. **Network-Layer Official IP Sync**
   ```bash
   npx -y no-anthropic sync-ips --format nginx   # or: cloudflare | caddy | apache | iptables | json
   ```

5. **PR Attribution & MCP Security Check**
   ```bash
   npx -y no-anthropic check-pr --block-mcp --json
   ```

## Deterministic Exit Codes
- `0`: Success / policy check passed.
- `1`: Policy failure (`check-pr` found Claude attribution) or runtime error.
- `2`: Legal/Compliance safety block (`RelicenseSafetyError` — multi-contributor without CLA or GPL incompatibility). Do NOT auto-pass `--force-relicense` without explicit user consent!

## Native MCP Integration (Zero Dependencies)
Register the built-in stdio MCP server in any MCP-capable agent (Cursor, Windsurf, Antigravity, Gemini CLI, Codex, Cline, VS Code):

```json
{
  "mcpServers": {
    "no-claude": {
      "command": "npx",
      "args": ["-y", "no-anthropic", "mcp"]
    }
  }
}
```

Exposed MCP tools: `no_claude_status`, `no_claude_audit`, `no_claude_toggle`, `no_claude_check_pr`, `no_claude_sync_ips`, `no_claude_revert`.
