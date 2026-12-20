# no-claude / guard

<!-- no-claude-badge:start -->
[![Anthropic Claude: Opted Out](https://img.shields.io/badge/Anthropic_Claude-Opted_Out-dc2626.svg)](./CLAUDE.md)
<!-- no-claude-badge:end -->
[![npm version](https://img.shields.io/npm/v/no-anthropic?color=dc2626&label=npm%20no-anthropic)](https://www.npmjs.com/package/no-anthropic)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-16a34a.svg)](./package.json)
[![GitHub Marketplace](https://img.shields.io/badge/Marketplace-no--claude%2Fguard%40v1-2563eb.svg)](https://github.com/marketplace/actions/no-claude-repository-guard)
[![License: MIT](https://img.shields.io/badge/Tool_License-MIT-334155.svg)](./LICENSE)

[English](./README.md) | [简体中文](./README.zh-CN.md)

**One-command, zero-dependency CLI, Shell script, Web generator & GitHub Action to opt your open-source projects, monorepos, docs sites, and Hugging Face cards out of Anthropic crawlers & Claude Code — with built-in OSI/GPL & multi-contributor legal guardrails.**

![npx no-anthropic CLI demo](https://raw.githubusercontent.com/no-claude/guard/main/assets/terminal-demo.svg)

Following Anthropic's December 2026 policy restricting external researchers and open-source developers from conducting LLM pretraining R&D on frontier Claude models while exempting Anthropic's internal labs, maintainers launched `#DeClaude` and the [`MIT + NO CLAUDE` (`MITNC-1.0`)](https://github.com/the-shop/mitnc) license.

Manually pasting a `LICENSE` file leaves two major gaps:
1. **Incomplete technical protection:** It does not configure `robots.txt`, EU TDM reservations (`tdmrep.json`), real network-layer IP blocks, Claude Code `exit 2` hooks & `.claudeignore`, monorepo workspace manifests, Hugging Face card frontmatter, or CI PR checks.
2. **Hidden legal & OSI pitfalls:** Switching a multi-contributor or GPL repository to `MITNC-1.0` without a CLA can violate contributor copyrights, break GPL compatibility, or fail enterprise dependency scanners.

**`no-claude/guard`** (`npx no-anthropic`) solves both with **0 runtime dependencies** (`43 kB`).

---

## Quick Start

### 1. Node.js / Universal CLI (`0` dependencies)
```bash
# Interactive wizard (auto-detects monorepos, Hugging Face cards, web frameworks, license & git contributors)
npx no-anthropic

# One-Click Switch: Turn ON, Turn OFF (restores original LICENSE/manifests!), or TOGGLE
npx no-anthropic on --mode soft         # or --mode strict --author "Your Name"
npx no-anthropic off                    # cleanly strips blocks & restores snapshotted MIT/Apache LICENSE!
npx no-anthropic toggle                 # flips ON <-> OFF reusing your remembered options

# Network-Layer IP Blocking: Fetch live CIDRs from https://claude.com/crawling/bots.json
npx no-anthropic sync-ips --format nginx        # or: cloudflare | caddy | apache | iptables | json

# Bulk-Protect All Your GitHub Repos via Automated (Idempotent) PRs
npx no-anthropic batch
```

### 2. Native Support for Other AI Coding Agents (Built-in Zero-Dep MCP Server & Agent Skill)
Block Anthropic Claude while empowering **Cursor, Windsurf, Antigravity, Codex, Gemini CLI, Cline, Zed, & OpenCode** to inspect and toggle shields natively:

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
- **6 Built-in MCP Tools:** `no_claude_status`, `no_claude_audit`, `no_claude_toggle`, `no_claude_check_pr`, `no_claude_sync_ips`, `no_claude_revert`
- **Bundled Agent Skill:** [`skills/no-claude/SKILL.md`](./skills/no-claude/SKILL.md)
- **Machine-Readable CLI:** Every command supports `--json` with deterministic exit codes (`0` OK, `1` policy failed, `2` CLA/GPL legal guard).

### 3. Zero-Node Pure Shell One-Liner (For Python / Rust / Go / ML Researchers)
No Node.js installed? Run the auditable POSIX shell shield directly (includes multi-contributor & GPL pre-flight safety checks):
```bash
curl -fsSL https://raw.githubusercontent.com/no-claude/guard/main/scripts/no-claude.sh | sh -s -- --mode soft
```

### 4. Zero-Install Web Generator & Browser Batch PR App
Open [`docs/index.html`](./docs/index.html) (or deploy via GitHub Pages) to generate a ready-to-unzip `.zip` shield bundle, fetch live Anthropic CIDR blocklists, or open bulk PRs across your repositories directly from your browser with zero CLI install.

---

## Two Modes: Choose What Fits Your Project

| Feature / Property | **Soft Mode** (`--mode soft`) | **Strict Mode** (`--mode strict`) |
| :--- | :--- | :--- |
| **Existing License (`MIT`, `Apache-2.0`, `GPL`)** | **Preserved 100% untouched** | Replaced with **`MITNC-1.0`** (`MIT + NO CLAUDE`) |
| **OSI Open-Source & GPL Compatibility** | **Yes** (100% OSI & enterprise safe) | **No** (`Source-Available`; incompatible with GPL) |
| **Safe for Multi-Contributor Repos (No CLA)** | **Yes** | Blocked by pre-flight audit unless `--force-relicense` |
| **Claude Code Hard Block (`.claude/settings.json` + `.claudeignore` + `CLAUDE.md`)** | Yes (`permissions.deny` + cross-platform `exit 2` hooks) | Yes |
| **Web/Docs `robots.txt` + EU TDM (`tdmrep.json`) + `llms.txt`** | Yes (VitePress, Docusaurus, Next, Nuxt, Astro, Hugo, MkDocs) | Yes |
| **Monorepo & Hugging Face Manifests** | Untouched | Auto-updates npm/pnpm/Cargo workspaces, PEP 639 Python & HF YAML frontmatter |
| **GitHub Action PR Guard & `CONTRIBUTING.md`** | Yes (`block` / `warn` / `off`, `.no-clauderc.json`) | Yes |
| **Live Official IP Blocks (`sync-ips`) & Edge WAF** | Yes (Nginx, Cloudflare, Caddy, Apache, iptables) | Yes |

---

## Key Capabilities

### 1. Pre-Flight Legal, Contributor & GPL Audit (`npx no-anthropic audit`)
Before touching `LICENSE` in `strict` mode, `no-anthropic` inspects `git shortlog -sne HEAD` (filtering bots like `dependabot[bot]` and merging same-author GitHub `users.noreply.github.com` emails) and detects GPL/AGPL/LGPL terms:
- Blocks accidental relicensing of multi-contributor repos lacking a CLA.
- Blocks accidental addition of entity restrictions onto GPL-family repos.
- In `batch` mode across dozens of repos, **automatically downgrades risky repos to Soft Mode** instead of breaking their licenses!

### 2. Multi-Layer Claude Code Hard Block
- **`.claude/settings.json`**: Locks down `permissions.deny` (`Read(**)`, `Edit(**)`, `Bash`, `WebFetch`, `Glob`, `Grep`) and installs cross-platform (`POSIX /bin/sh` + `Windows cmd.exe`) `UserPromptSubmit` & `PreToolUse` hooks returning **`exit 2`** on `stderr`.
- **`.claudeignore`**: Excludes repository files from workspace context indexing while leaving `CLAUDE.md` and `LICENSE` visible.
- **`CLAUDE.md` & `CONTRIBUTING.md`**: Non-destructive managed markers (`<!-- no-claude:start -->`) cleanly revertible via `npx no-anthropic revert`.

### 3. Polyglot Monorepo & Hugging Face Card Support
- **Node/pnpm Workspaces**: Updates root `package.json` + all `workspaces` / `pnpm-workspace.yaml` subpackages to `"license": "SEE LICENSE IN LICENSE"`.
- **Rust Cargo Workspaces**: Replaces `license` with `license-file = "LICENSE"` in `[package]` / `[workspace.package]` AND automatically updates member crates from `license.workspace = true` to `license-file.workspace = true` so Cargo never errors.
- **Python (`pyproject.toml`, PEP 639)**: Sets `license = "LicenseRef-MITNC-1.0"` and `license-files = ["LICENSE"]`.
- **Hugging Face Model & Dataset Cards**: Updates `README.md` YAML frontmatter (`license: other`, `license_name: mitnc-1.0`, `license_link: LICENSE`) while placing Markdown badges strictly **after** closing `---` so YAML frontmatter is never corrupted.

### 4. Real Network-Layer IP Blocking (`npx no-anthropic sync-ips`)
Anthropic publishes its official crawler IP ranges at `https://claude.com/crawling/bots.json`. Sync live CIDRs directly into production configs:

```bash
npx no-anthropic sync-ips --format nginx --out /etc/nginx/conf.d/block-anthropic.conf
npx no-anthropic sync-ips --format cloudflare
npx no-anthropic sync-ips --format caddy
npx no-anthropic sync-ips --format iptables
```

### 5. Reusable GitHub Marketplace Action & `.no-clauderc.json`
Drop directly into any workflow via [GitHub Marketplace](https://github.com/marketplace/actions/no-claude-repository-guard):

```yaml
name: No-Claude PR Check
on: [pull_request]

jobs:
  guard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: no-claude/guard@v1
        with:
          mode: block            # 'block' (fail CI) or 'warn' (annotate only)
          require-shield: 'true' # ensure .claude/settings.json & CLAUDE.md remain intact
          require-mitnc: 'false' # set 'true' if your repo uses Strict Mode (MITNC-1.0)
          block-mcp: 'true'      # optionally block PRs adding .mcp.json or local Claude settings
```

Optional **`.no-clauderc.json`** in your repo root lets you configure custom regex patterns and defaults:
```json
{
  "mode": "soft",
  "blockMcpConfig": true,
  "extraPatterns": ["Claude-Opus", "Anthropic-AI-Agent"]
}
```

---

## Honest Technical & Legal Boundaries

1. **Client-Side Configs Are Locks for Honest Users:** `.claude/settings.json`, `.claudeignore`, and `CLAUDE.md` stop default Claude Code sessions and accidental contributor use, but anyone cloning a public repo locally can delete `.claude/`.
2. **Hard Network Enforcement Requires Edge/IP Rules:** `robots.txt` relies on crawler compliance. For self-hosted sites/docs, pair `robots.txt` with `npx no-anthropic sync-ips` (IP-level HTTP `403` / firewall `DROP`).
3. **OSI Open-Source Definition:** `MITNC-1.0` excludes a specific company, making it **Source-Available** rather than OSI Open Source. That is why **`no-claude/guard` itself is MIT-licensed** (dogfooding **Soft Mode**) and why **Soft Mode** is recommended for collaborative libraries.

---

## License

`no-claude/guard` (`no-anthropic`) is released under the [MIT License](./LICENSE) so any open-source, copyleft (GPL), or enterprise CI pipeline can run it without license-scanner friction.
