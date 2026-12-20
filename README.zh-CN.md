# no-claude（一键防 Claude 开源护盾）

[English](./README.md) | [简体中文](./README.zh-CN.md)

**零运行时依赖（0 Dependencies）的一键 CLI 与 GitHub Action：帮开源作者把爬虫屏蔽、EU TDM 法律声明、Claude Code 本地硬拦截、`MITNC-1.0` 多语言生态适配与 GitHub 批量提 PR 一次打通。**

---

## 背景：为什么做这个工具？

2026 年 12 月，Anthropic 宣布限制外部公开用户使用其新一代模型辅助大语言模型（LLM）预训练研究，却对自身内部研究模型豁免。这引发了开源与 AI 研究社区的 `#DeClaude` 抵制潮，[`MIT + NO CLAUDE` (`MITNC-1.0`)](https://github.com/the-shop/mitnc) 许可证随之爆火。

但如果只是手动复制一份 `LICENSE` 文件，会遇到两个很现实的痛点：
1. **防护不完整**：光换 `LICENSE` 并不会自动配置文档站 `robots.txt`、欧盟 TDM 机器可读拒爬声明（`tdmrep.json`）、阻断 Claude Code 运行的 `.claude/settings.json` + `exit 2` Hook、各语言包管理器元数据（`package.json` / `Cargo.toml` / `pyproject.toml`）以及拦截 Claude PR 的 CI 检查。
2. **容易踩开源合规与版权大坑**：`MITNC-1.0` 属于 **Source-Available（源码可用）** 而非 OSI 认证开源协议（不兼容 GPL，也可能被大厂法务扫描器拦截）；且如果仓库曾合并过其他贡献者的 PR 而未签 CLA，作者**无权单方面篡改他人历史贡献的许可证**。

**`no-claude`** 把整套流程做成了一行命令，并内置了自动法律风险预检与温和/硬核双模式。

---

## 10 秒上手

在任意项目根目录运行交互式向导（自动识别语言生态、前端/文档框架、当前许可证和 Git 历史贡献者）：

```bash
npx no-anthropic
```

### 一行命令非交互式执行

```bash
# 1. 温和模式（推荐）：完全保留原有的 MIT / Apache / GPL 真正开源协议不变，
#    一键配好爬虫屏蔽、欧盟 TDM 声明、Claude Code 硬拦截、Edge WAF 规则与 PR 检查
npx no-anthropic --mode soft --edge -y

# 2. 硬核模式：切换为 MITNC-1.0 协议 + 自动修改 package.json / Cargo.toml / pyproject.toml
#    + 全套技术层拦截（内置多贡献者与 GPL 安全预检！）
npx no-anthropic --mode strict --author "Your Name" -y

# 3. GitHub 批量模式（杀手级功能）：交互式勾选名下几十个仓库，一键批量提 PR！
npx no-anthropic batch
```

---

## 核心特性

### 1. 温和模式 vs 硬核模式（解决开源作者最大顾虑）
- **温和模式（`--mode soft`，默认推荐）**：不动原有 `LICENSE` 和包配置，100% 保持 OSI 开源属性与大厂依赖兼容性；专注于 `robots.txt`、`tdmrep.json`、`.claude/settings.json`、`CLAUDE.md`、WAF 规则与 PR 门禁。
- **硬核模式（`--mode strict`）**：拉取并填充版权年份与作者信息，生成标准 `MITNC-1.0` 协议，同时按各生态规范精准改写包配置：
  - **Node / TypeScript (`package.json`)**：`"license": "SEE LICENSE IN LICENSE"`
  - **Rust (`Cargo.toml`)**：`license-file = "LICENSE"`（自动移除 `[package]` 中互斥的 `license = "..."`，防止 `cargo publish` 报错）
  - **Python (`pyproject.toml`, PEP 639)**：`license = "LicenseRef-MITNC-1.0"` 与 `license-files = ["LICENSE"]`
  - **PHP (`composer.json`)**：`"license": "LicenseRef-MITNC-1.0"`

### 2. 技术层“防 Claude Code”硬拦截（`.claude/settings.json` + `CLAUDE.md`）
单纯写 `CLAUDE.md` 只是软提示，大模型在复杂上下文中可能忽略。`no-claude` 同时生成符合 Claude Code 规范的 `.claude/settings.json`：
- 在 `permissions.deny` 中封禁 `Read(**)`、`Edit(**)`、`Bash`、`WebFetch`、`Glob`、`Grep`（规避了已废弃且会触发警告的 `Write(...)` 规则）；
- 注入跨平台（同时兼容 macOS/Linux `/bin/sh` 与 Windows `cmd.exe`，无需额外脚本文件或 `chmod`）的 `UserPromptSubmit` 与 `PreToolUse` Hook，直接输出 `stderr` 提示并返回 **`exit 2`** 强制阻断执行。

### 3. 自动识别文档站与前端框架的爬虫屏蔽
自动检测 **VitePress** (`docs/public/`)、**Docusaurus** (`static/`)、**Next.js / Nuxt / Astro / Vite** (`public/`)、**SvelteKit / Hugo** (`static/`)、**MkDocs** (`docs/`) 等目录：
- 写入受管标记包裹的 `robots.txt` 规则，封禁 `ClaudeBot`、`Claude-SearchBot`、`Claude-User`、`Claude-Web`、`anthropic-ai`（也支持 `--crawlers training-only` 仅禁止训练爬虫、保留搜索引用）；
- 生成符合欧盟《数字化单一市场版权指令》（EU Directive 2019/790 第 4(3) 条）与 W3C 标准的 `.well-known/tdmrep.json`；
- 加上 `--edge` 参数可一键生成 **Cloudflare WAF 表达式**、**Nginx**、**Apache `.htaccess`** 与 **Next.js/Vercel Middleware** 的 403 硬拦截配置模板。

### 4. 内置多贡献者版权与 GPL 冲突预检（`no-claude audit`）
切换 `MITNC-1.0` 前自动运行 `git shortlog -sne HEAD`（自动剔除 `dependabot[bot]` 等机器人提交，并自动合并同一作者本地邮箱与 GitHub `users.noreply.github.com` 邮箱）：
- 若检测到**多名人类贡献者**或 **GPL 家族协议**，立即弹出醒目的法律风险拦截提示，引导一键改用温和模式（若确实签有 CLA，可通过 `--force-relicense` 显式放行）。

### 5. 多仓库一键批量提 PR（`no-claude batch`）
直接复用本地 `gh auth login` 凭据或 `GITHUB_TOKEN`：
- 终端上下键 + 空格勾选仓库（支持 `--org`、`--filter`、`--dry-run`）；
- **安全降级保护**：批量跑 `strict` 模式时，遇到名下有多人贡献或使用 GPL 的仓库，会自动将其安全降级为 `soft` 模式并在 PR 描述中注明原因，绝不误踩法律红线；
- **零凭据泄露**：通过临时 HTTP Header 传递 Token，绝不把 Token 写入 `.git/config` URL。

### 6. 无损回滚（`no-claude revert`）
所有修改均采用受管区间标记（`<!-- no-claude:start -->`、`# >>> no-claude:start >>>`），随时运行 `npx no-anthropic revert` 即可干净卸载技术屏蔽块，100% 保留你原有的 `robots.txt`、`CLAUDE.md` 和 `README.md` 内容。

---

## 坦诚说明技术与法律边界

- **本地配置“防君子不防小人”**：`.claude/settings.json` 与 `CLAUDE.md` 能有效拦截默认的 Claude Code 会话与遵守规范的贡献者，但公开仓库被克隆到本地后，用户可以从本地磁盘删除 `.claude/` 目录。
- **爬虫强拦截建议上 WAF**：`robots.txt` 依赖爬虫自觉遵守（Anthropic 官方声明其爬虫遵守 `robots.txt`）；若你的文档站或自建代码托管站需要强制阻断，建议配合 `--edge` 生成的 Cloudflare WAF / Nginx 规则返回 HTTP `403`。
- **为什么本工具自身采用 MIT 协议**：为了确保任何 GPL 项目和企业级 CI 流水线都能零阻碍地运行 `npx no-anthropic` 与 GitHub Action，本工具自身保持标准 [MIT License](./LICENSE)，同时使用自身的 **Soft Mode** 进行自举防护（Dogfooding）。

---

## 发布到 GitHub 与 npm 指南（给仓库作者）

```bash
# 1. 编译并运行完整测试套件
npm test

# 2. 检查即将发布的 npm 包文件列表（仅包含精简编译产物、action.yml 与文档）
npm pack --dry-run

# 3. 登录并发布到 npm（包名 no-claude 或 declaude-shield）
npm login
npm publish
```
