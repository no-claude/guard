# no-claude / guard（一键防 Claude / Anthropic 全栈开源护盾）

[English](./README.md) | [简体中文](./README.zh-CN.md)

**零运行时依赖（`0` Dependencies、`43 kB`）的一键 CLI、纯 Shell 脚本、网页生成器与 GitHub Marketplace Action：帮开源作者、Monorepo 维护者与 AI/Hugging Face 开发者一次性打通爬虫封禁、真实官方 IP 拦截、EU TDM 声明、Claude Code 硬阻断、`MITNC-1.0` 多生态适配与多仓库批量提 PR。**

![npx no-anthropic CLI 演示](https://raw.githubusercontent.com/no-claude/guard/main/assets/terminal-demo.svg)

---

## 10 秒上手

### 1. Node.js 通用 CLI（推荐，零第三方依赖）
```bash
# 交互式向导（自动检测 Monorepo、Hugging Face 卡片、文档站框架、许可证与历史贡献者）
npx no-anthropic

# 一键开关（记住你的模式/参数；严格模式开启前自动快照备份，off 时连原 LICENSE 也能 100% 还原！）
npx no-anthropic on --mode soft         # 或 --mode strict --author "Your Name"
npx no-anthropic off                    # 一键关闭并无损还原原协议与包配置（加 --purge 清除状态文件）
npx no-anthropic toggle                 # 开着就关、关着就开

# 真实网络层 IP 封禁：直连 Anthropic 官方 bots.json 拉取最新 CIDR 段
npx no-anthropic sync-ips --format nginx       # 支持 nginx / cloudflare / caddy / apache / iptables / json

# 多仓库一键批量提 PR（幂等更新已有 PR，遇到多人/GPL 仓库自动降级为温和模式！）
npx no-anthropic batch
```

### 2. 专为其他 AI Agent 打造（零依赖内置 MCP Server + Agent Skill）
屏蔽 Claude 的同时，让 **Cursor / Windsurf / Antigravity / Codex / Gemini CLI / Cline / OpenCode** 直接操控开关与审计：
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
- 内置 6 个标准 MCP 工具：`no_claude_status`、`no_claude_audit`、`no_claude_toggle`、`no_claude_check_pr`、`no_claude_sync_ips`、`no_claude_revert`
- 仓库自带标准 Agent Skill：[skills/no-claude/SKILL.md](./skills/no-claude/SKILL.md)
- 所有 CLI 命令均支持 `--json` 结构化输出与确定性退出码（`0` 成功 / `1` 策略未过 / `2` 版权或 GPL 拦截）。

### 3. 无 Node.js 环境：纯 Shell 一键脚本（专为 Python / Rust / AI 炼丹社区打造）
```bash
curl -fsSL https://raw.githubusercontent.com/no-claude/guard/main/scripts/no-claude.sh | sh -s -- --mode soft
```

### 4. 零安装纯前端网页生成器（[docs/index.html](./docs/index.html)）
支持浏览器直接配置并一键下载 `.zip` 防护包、拉取官方 IP 封禁规则，以及 100% 纯前端调用 GitHub API 批量给名下多个仓库提 PR（Token 仅留内存、不经任何中转服务器）。

---

## `v1.1.0` 全栈防护矩阵

1. **温和模式 vs 硬核模式（解决开源作者最大合规顾虑）**
   - **温和模式（`--mode soft`）**：完全不动原有 `LICENSE` 和包配置，保持 100% OSI 开源兼容；
   - **硬核模式（`--mode strict`）**：采用官方 `MITNC-1.0` 并自动适配：
     - **Node / pnpm Monorepo**：根目录与所有 workspace 子包 `package.json` 同步改写；
     - **Rust Cargo Workspace**：自动把根 `[workspace.package]` 改为 `license-file = "LICENSE"`，并把子 crate 中的 `license.workspace = true` 同步修正为 `license-file.workspace = true`（彻底避免 Cargo 编译报错）；
     - **Python（PEP 639 / Poetry）**：`license = "LicenseRef-MITNC-1.0"` + `license-files = ["LICENSE"]`；
     - **Hugging Face Model/Dataset Card**：精准更新 `README.md` 顶部 YAML Frontmatter（`license: other` / `license_name: mitnc-1.0` / `license_link: LICENSE`），且 Badge 插入严格位于 `---` 之后，绝不破坏 Frontmatter。
2. **多贡献者版权 & GPL 冲突预检（`npx no-anthropic audit`）**
   - 自动解析 `git shortlog`（剔除 Dependabot 等机器人，自动合并同一作者本地邮箱与 GitHub `noreply` 邮箱）；若无 CLA 却有多名外部贡献者或项目为 GPL 协议，阻止误换协议并在批量模式下自动安全降级为温和模式。
3. **三层 Claude Code 本地拦截**
   - `.claude/settings.json`（`permissions.deny` + 跨 Windows/Linux/macOS 的 `exit 2` 强制中断 Hook）+ `.claudeignore`（屏蔽源码索引、仅保留 `CLAUDE.md`/`LICENSE` 可见）+ 受管 `CLAUDE.md`。
4. **爬虫 + 欧盟 TDM + 真实官方 IP 段封禁**
   - 自动识别 VitePress、Docusaurus、Next.js、Nuxt、Astro、SvelteKit、Hugo、MkDocs 静态目录，配置 `robots.txt`、`.well-known/tdmrep.json` 及可选 `llms.txt`；
   - `npx no-anthropic sync-ips` 实时抓取 `https://claude.com/crawling/bots.json` 生成防 UA 伪造的真 IP 封禁规则。
5. **GitHub Marketplace Action 与 `.no-clauderc.json` 自定义规则**
   - 在任意仓库直接引用 **`uses: no-claude/guard@v1`**，支持 `block-mcp: 'true'` 拦截 `.mcp.json` 注入及通过 `.no-clauderc.json` 扩展自定义正则。
6. **受管标记 & 无损回滚（`npx no-anthropic revert`）**
   - 所有写入均使用受管区块标记，随时一键卸载技术屏蔽而不破坏原有配置。

---

## 坦诚说明技术与法律边界

- **本地配置“防君子不防小人”**：`.claude/settings.json` / `.claudeignore` / `CLAUDE.md` 可拦截默认 Claude Code 会话与遵守规范的贡献者，但公开代码被克隆到本地后，用户可手动删除本地 `.claude/`。
- **爬虫强拦截建议上 IP / WAF**：`robots.txt` 依赖爬虫自觉遵守；需要强制阻断时，请用 `npx no-anthropic sync-ips` 部署 Nginx / Cloudflare / iptables 规则。
- **本工具采用 MIT 协议**：确保任何 GPL 项目与企业级 CI 流水线零摩擦运行本工具与 GitHub Action。
