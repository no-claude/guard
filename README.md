# no-claude

<!-- no-claude-badge:start -->
[![Anthropic Claude: Opted Out](https://img.shields.io/badge/Anthropic_Claude-Opted_Out-dc2626.svg)](./CLAUDE.md)
<!-- no-claude-badge:end -->
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-16a34a.svg)](./package.json)
[![Node >= 18](https://img.shields.io/badge/node-%3E%3D18-334155.svg)](./package.json)
[![License: MIT](https://img.shields.io/badge/Tool_License-MIT-2563eb.svg)](./LICENSE)

[English](./README.md) | [简体中文](./README.zh-CN.md)

**One-command CLI & GitHub Action to opt your open-source projects out of Anthropic's crawlers, training pipelines, and Claude Code agents — with built-in OSI/GPL & multi-contributor legal guardrails.**

Following Anthropic's December 2026 policy blocking external researchers and open-source developers from conducting LLM pretraining R&D on frontier Claude models while exempting Anthropic's internal labs, thousands of maintainers joined `#DeClaude` and adopted the [`MIT + NO CLAUDE` (`MITNC-1.0`)](https://github.com/the-shop/mitnc) license.

However, manually downloading a `LICENSE` file has two real problems:
1. **Incomplete technical coverage:** Changing `LICENSE` alone does not configure `robots.txt` for docs sites, EU TDM machine-readable reservations (`tdmrep.json`), `.claude/settings.json` hard-blocks, ecosystem manifests (`package.json`, `Cargo.toml`, `pyproject.toml`), or PR checks.
2. **Hidden legal & OSI pitfalls:** Switching an existing multi-contributor or GPL project to `MITNC-1.0` without a CLA can violate contributor copyrights, break GPL compatibility, or trip enterprise license scanners.

**`no-claude` solves both** in a **zero-dependency** (`0` runtime npm dependencies) CLI and GitHub Action.

---

## Quick Start

Run interactively inside any project (auto-detects your stack, web framework, license, and git contributors):

```bash
npx no-anthropic
```

### One-Shot Non-Interactive Commands

```bash
# Soft Mode (Recommended): Keep your true OSI license (MIT/Apache/GPL) untouched,
# while blocking Anthropic crawlers, EU TDM, Claude Code, and Claude-authored PRs
npx no-anthropic --mode soft --edge -y

# Strict Mode: Switch LICENSE + package manifests (npm/Cargo/Python/Composer) to MITNC-1.0
# + apply all technical blocks (automatically runs contributor & GPL pre-flight safety checks!)
npx no-anthropic --mode strict --author "Your Name" -y

# Multi-Repo Batch Mode: Interactively select from your GitHub repos & open PRs in bulk!
npx no-anthropic batch
```

---

## Two Modes: Choose What Fits Your Project

| Feature / Property | **Soft Mode** (`--mode soft`) | **Strict Mode** (`--mode strict`) |
| :--- | :--- | :--- |
| **Existing License (`MIT`, `Apache-2.0`, `GPL`)** | **Preserved 100% untouched** | Replaced with **`MITNC-1.0`** (`MIT + NO CLAUDE`) |
| **OSI Open-Source & GPL Compatibility** | **Yes** (100% OSI & enterprise friendly) | **No** (`Source-Available`; incompatible with GPL) |
| **Safe for Multi-Contributor Repos (No CLA)** | **Yes** | Blocked by pre-flight check unless `--force-relicense` |
| **Claude Code Hard Block (`.claude/settings.json`)** | Yes (`permissions.deny` + `exit 2` hooks) | Yes (`permissions.deny` + `exit 2` hooks) |
| **Agent Halt Directive (`CLAUDE.md`)** | Yes (non-destructive managed block) | Yes (non-destructive managed block) |
| **Web & Docs `robots.txt` Block** | Yes (auto-detects Next/VitePress/Docusaurus/Astro/etc.) | Yes |
| **EU Directive 2019/790 TDM Opt-Out (`tdmrep.json`)** | Yes (`.well-known/tdmrep.json`) | Yes (`.well-known/tdmrep.json` + Section 2 clause) |
| **Manifest Updates (`package.json` / `Cargo.toml` / `pyproject.toml`)** | Untouched | Auto-updated per ecosystem spec |
| **GitHub Action PR & Integrity Guard** | Yes (`block` / `warn` / `off`) | Yes (`block` / `warn` / `off`) |
| **Edge WAF Rules (Cloudflare / Nginx / Apache / Vercel)** | Optional (`--edge`) | Optional (`--edge`) |

---

## What `no-claude` Configures

### 1. Pre-Flight Contributor & GPL Legal Audit (`no-claude audit`)
Before touching `LICENSE` in `strict` mode, `no-claude` inspects `git shortlog -sne HEAD` (automatically filtering bots like `dependabot[bot]` and deduplicating same-author GitHub `noreply` emails) and parses your existing license:
- **Multi-Contributor Guard:** If external human contributors exist without a CLA, you cannot legally relicense their historical commits unilaterally. `no-claude` warns you immediately and recommends **Soft Mode**.
- **GPL Family Guard:** `GPL` / `AGPL` / `LGPL` prohibit adding entity-specific restrictions ("further restrictions"). `no-claude` prevents accidental GPL breakage.

### 2. Claude Code Hard Block (`.claude/settings.json` + `CLAUDE.md`)
Instructing an LLM via `CLAUDE.md` alone is advisory. `no-claude` pairs `CLAUDE.md` with declarative enforcement in `.claude/settings.json`:
- Locks down `permissions.deny` (`Read(**)`, `Edit(**)`, `Bash`, `WebFetch`, `Glob`, `Grep` — avoiding deprecated `Write(...)` rules that trigger schema warnings).
- Installs cross-platform (`POSIX /bin/sh` + `Windows cmd.exe`) `UserPromptSubmit` and `PreToolUse` hooks that return **`exit 2`** and emit a halt message to `stderr`, forcing compliant Claude Code sessions to abort tool execution immediately.

### 3. Framework-Aware Crawler & EU TDM Blocking
Auto-detects static asset directories across **VitePress**, **Docusaurus**, **Next.js**, **Nuxt**, **Astro**, **Vite**, **SvelteKit**, **Hugo**, **MkDocs**, and plain repositories:
- Appends a managed `robots.txt` block disabling `ClaudeBot`, `Claude-SearchBot`, `Claude-User`, `Claude-Web`, and `anthropic-ai` (or pass `--crawlers training-only` to block `ClaudeBot` training while keeping `Claude-SearchBot` / `Claude-User` citations open).
- Writes `.well-known/tdmrep.json` (`"tdm-reservation": 1`) pursuant to the W3C TDM Reservation Protocol and **Article 4(3) of EU Directive 2019/790**.
- With `--edge`, generates `.no-claude/edge-blocking-rules.md` containing copy-paste **Cloudflare WAF expressions**, **Nginx**, **Apache `.htaccess`**, and **Next.js/Vercel Edge Middleware** HTTP `403` blocks.

### 4. Polyglot Manifest Updates (in `strict` mode)
Because `MITNC-1.0` is not in the core SPDX license list, naive SPDX strings break package managers. `no-claude` applies the exact valid format per ecosystem:
- **`package.json` (npm/Node):** `"license": "SEE LICENSE IN LICENSE"`
- **`Cargo.toml` (Rust):** `license-file = "LICENSE"` (automatically removes mutually exclusive `license = "..."` inside `[package]` so `cargo publish` / `cargo build` never errors)
- **`pyproject.toml` (Python, PEP 639):** `license = "LicenseRef-MITNC-1.0"` and `license-files = ["LICENSE"]`
- **`composer.json` (PHP):** `"license": "LicenseRef-MITNC-1.0"`

### 5. GitHub Multi-Repo Batch PRs (`no-claude batch`)
Have 30+ repositories on GitHub? Authenticate via GitHub CLI (`gh auth login`) or `GITHUB_TOKEN` and run:

```bash
# Interactive multi-select picker across all your repositories:
npx no-anthropic batch

# Preview across an organization without opening PRs:
npx no-anthropic batch --org my-org --mode strict --dry-run
```

- **Zero Token Leakage:** Passes credentials via ephemeral HTTP `Authorization` headers (`http.extraheader`) — tokens are never written to `.git/config` or remote URLs.
- **Smart Auto-Downgrade:** If you run `batch --mode strict` across 25 repos and 4 of them have external contributors or GPL licenses, `no-claude` automatically downgrades those 4 PRs to **Soft Mode** (preserving their existing licenses) and documents why in the PR description!

---

## CLI Commands Reference

```bash
npx no-anthropic                     # Interactive setup wizard in current directory
npx no-anthropic audit               # Run legal, contributor, and crawler readiness audit (--json supported)
npx no-anthropic status              # Inspect which of the 8 protection layers are active
npx no-anthropic check-pr            # Scan commits & PR metadata for Claude attribution trailers
npx no-anthropic batch               # Bulk-protect multiple GitHub repositories via automated PRs
npx no-anthropic revert              # Cleanly remove managed no-claude blocks without losing existing configs
```

---

## Using as a Reusable GitHub Action

In addition to the standalone `.github/workflows/no-claude.yml` generated by the CLI, you can use this repository directly as a composite GitHub Action:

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
      - uses: aya71404/no-claude@v1
        with:
          mode: block            # 'block' (fail check) or 'warn' (annotate only)
          require-shield: 'true' # ensure .claude/settings.json & CLAUDE.md remain intact
          require-mitnc: 'false' # set 'true' if your repo uses MITNC-1.0
```

---

## Honest Technical & Legal Boundaries

We believe developer tools earn trust through transparency rather than hype:

1. **Client-Side Agent Configs Are Locks for Honest Locks (`防君子不防小人`):** `.claude/settings.json` and `CLAUDE.md` effectively halt default Claude Code sessions, accidental contributor usage, and automated workflows, but anyone who clones a public repo locally can delete `.claude/` on their disk.
2. **Robots.txt vs. Edge WAF:** Anthropic states that `ClaudeBot`, `Claude-SearchBot`, and `Claude-User` honor `robots.txt`. For public documentation or self-hosted Git forges where hard enforcement matters, pair `robots.txt` with the generated Cloudflare WAF / Nginx HTTP `403` rules (`--edge`) and Anthropic's published IP list (`https://claude.com/crawling/bots.json`).
3. **OSI Definition & License Choice:** Because `MITNC-1.0` discriminates against a named entity, it is **Source-Available**, not OSI-approved Open Source. That is why **`no-claude` itself is MIT-licensed** (dogfooding **Soft Mode**) and why **Soft Mode** is the default recommendation for collaborative open-source libraries.

---

## License

This tool (`no-claude`) is released under the [MIT License](./LICENSE) so it can be run freely inside any open-source, copyleft (GPL), or enterprise CI pipeline without license-scanner friction.
