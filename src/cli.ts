#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  CiGuardMode,
  CrawlerScope,
  IpBlockFormat,
  ProtectionMode,
  RepoAuditReport,
} from './types.js';
import { auditRepository } from './audit.js';
import {
  RelicenseSafetyError,
  applyShield,
  checkPr,
  isShieldEnabled,
  revertShield,
  switchShield,
} from './shield.js';
import { readShieldState } from './state.js';
import {
  fetchOwnedRepositories,
  fetchSpecificRepo,
  processSingleRepoBatch,
  resolveGithubToken,
} from './batch.js';
import { fetchAnthropicBotIps, formatIpBlockRules } from './ips.js';
import { startMcpStdioServer } from './mcp.js';
import {
  c,
  printBanner,
  promptConfirm,
  promptInput,
  promptMultiSelect,
  promptSelect,
} from './tui.js';

const VERSION = '1.1.0';

interface ParsedArgs {
  command: string;
  flags: Record<string, string | boolean>;
  positionals: string[];
}

function parseArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  let i = 0;

  const booleanFlags = new Set([
    'help',
    'h',
    'version',
    'v',
    'yes',
    'y',
    'dry-run',
    'force-relicense',
    'edge',
    'no-edge',
    'no-badge',
    'no-robots',
    'no-tdm',
    'no-claude-code',
    'no-claudeignore',
    'contributing',
    'llms-txt',
    'block-mcp',
    'purge',
    'json',
    'warn-only',
    'require-shield',
    'require-mitnc',
    'include-forks',
    'public-only',
  ]);

  while (i < argv.length) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        const key = arg.slice(2, eqIdx);
        const val = arg.slice(eqIdx + 1);
        flags[key] = val;
      } else {
        const key = arg.slice(2);
        if (booleanFlags.has(key)) {
          flags[key] = true;
        } else if (i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
          flags[key] = argv[i + 1];
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else if (arg.startsWith('-') && arg.length === 2) {
      const short = arg.slice(1);
      if (booleanFlags.has(short)) {
        flags[short] = true;
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('-')) {
        flags[short] = argv[i + 1];
        i++;
      } else {
        flags[short] = true;
      }
    } else {
      positionals.push(arg);
    }
    i++;
  }

  const knownCommands = new Set([
    'init',
    'apply',
    'on',
    'off',
    'toggle',
    'audit',
    'status',
    'revert',
    'undo',
    'check-pr',
    'batch',
    'sync-ips',
    'mcp',
    'help',
  ]);

  let command = 'init';
  if (positionals.length > 0 && knownCommands.has(positionals[0])) {
    command = positionals.shift()!;
  }

  return { command, flags, positionals };
}

function printHelp(): void {
  printBanner(VERSION);
  console.log(`  ${c.bold('USAGE')}`);
  console.log(`    $ npx no-anthropic [command] [options]`);
  console.log('');
  console.log(`  ${c.bold('ONE-CLICK SWITCH COMMANDS')}`);
  console.log(
    `    ${c.green('on')}          Turn shield ON immediately (reuses remembered mode/options or defaults to soft)`
  );
  console.log(
    `    ${c.red('off')}         Turn shield OFF cleanly (restores snapshotted LICENSE & manifests if Strict Mode was used)`
  );
  console.log(
    `    ${c.cyan('toggle')}      Flip shield state in 1 command (ON -> OFF, or OFF -> ON)`
  );
  console.log('');
  console.log(`  ${c.bold('ALL COMMANDS')}`);
  console.log(
    `    ${c.cyan('init')}        Interactive wizard or one-shot setup for a local repository ${c.dim('(default)')}`
  );
  console.log(
    `    ${c.cyan('audit')}       Pre-flight check: license, OSI/GPL risks, git contributors & exposure`
  );
  console.log(
    `    ${c.cyan('status')}      Show switch state (ON/OFF) and all 12 protection layers`
  );
  console.log(
    `    ${c.cyan('batch')}       Select multiple GitHub repos and open/update shield PRs in bulk`
  );
  console.log(
    `    ${c.cyan('sync-ips')}    Fetch Anthropic's live crawler IP CIDRs -> Nginx/Cloudflare/Caddy/iptables`
  );
  console.log(
    `    ${c.cyan('check-pr')}    Scan git commits, PR metadata, & MCP configs for Claude attribution`
  );
  console.log(
    `    ${c.cyan('mcp')}         Start zero-dependency stdio MCP server for Cursor/Codex/Gemini/Antigravity/Cline`
  );
  console.log(
    `    ${c.cyan('revert')}      Alias for off (--purge removes saved .no-claude/state.json)`
  );
  console.log('');
  console.log(`  ${c.bold('KEY OPTIONS')}`);
  console.log(
    `    ${c.yellow('--mode <soft|strict>')}     ${c.bold('soft')}: keep OSI open-source license, block crawlers & Claude Code`
  );
  console.log(
    `                             ${c.bold('strict')}: snapshot & switch LICENSE, workspaces, & HF cards to MITNC-1.0`
  );
  console.log(
    `    ${c.yellow('--author "<name>"')}        Copyright holder for MITNC-1.0 (auto-detected by default)`
  );
  console.log(
    `    ${c.yellow('--crawlers <all|training-only>')}  Block all Anthropic bots (default) or AI training only`
  );
  console.log(
    `    ${c.yellow('--ci-mode <block|warn|off>')}      Configure GitHub Action PR guard (default: block)`
  );
  console.log(
    `    ${c.yellow('--edge / --contributing / --llms-txt')}  Enable additional protection files`
  );
  console.log(
    `    ${c.yellow('--purge')}                  With off/revert: also delete .no-claude/state.json`
  );
  console.log(
    `    ${c.yellow('--json')}                   Machine-readable JSON output for agents & scripts`
  );
  console.log(
    `    ${c.yellow('--dry-run')}                Preview changes without modifying files`
  );
  console.log(
    `    ${c.yellow('--dir <path>')}             Target repository directory (default: current directory)`
  );
  console.log('');
  console.log(`  ${c.bold('EXAMPLES')}`);
  console.log(`    $ npx no-anthropic on --mode soft`);
  console.log(`    $ npx no-anthropic toggle`);
  console.log(`    $ npx no-anthropic off`);
  console.log(`    $ npx no-anthropic mcp`);
  console.log(`    $ npx no-anthropic sync-ips --format nginx`);
  console.log('');
}

function printAuditSummary(audit: RepoAuditReport): void {
  console.log(`  ${c.bold('Repository Pre-Flight Audit')} ${c.dim(`(${audit.rootDir})`)}`);
  console.log(
    `    • Ecosystems:    ${
      audit.ecosystems.length > 0
        ? c.cyan(audit.ecosystems.join(', '))
        : c.dim('generic / source')
    }`
  );
  console.log(
    `    • Web Targets:   ${audit.webTargets
      .map((t) => `${c.cyan(t.robotsPath)} ${c.dim(`[${t.framework}]`)}`)
      .join(', ')}`
  );

  const licLabel = audit.license.detectedLicenseId
    ? audit.license.isAlreadyMitnc
      ? c.red('MITNC-1.0 (Source-Available)')
      : audit.license.isGplFamily
        ? c.yellow(`${audit.license.detectedLicenseId} (Copyleft / GPL-family)`)
        : c.green(`${audit.license.detectedLicenseId}`)
    : c.dim('None detected');
  console.log(`    • License:       ${licLabel}`);

  if (audit.contributors.length === 0) {
    console.log(
      `    • Contributors:  ${c.dim(
        audit.isGitRepo ? 'No commits yet' : 'Not a Git repository'
      )}`
    );
  } else if (audit.contributors.length === 1) {
    const sole = audit.contributors[0];
    console.log(
      `    • Contributors:  ${c.green(`1 sole author (${sole.name}, ${sole.commits} commit${sole.commits === 1 ? '' : 's'})`)}`
    );
  } else {
    const preview = audit.contributors
      .slice(0, 3)
      .map((x) => `${x.name} (${x.commits})`)
      .join(', ');
    console.log(
      `    • Contributors:  ${c.yellow(
        `${audit.contributors.length} human contributors`
      )} ${c.dim(`[${preview}${audit.contributors.length > 3 ? ', ...' : ''}]`)}`
    );
  }
  console.log('');
}

function printStatusChecklist(rootDir: string, audit: RepoAuditReport): void {
  const enabled = isShieldEnabled(rootDir);
  const state = readShieldState(rootDir);
  const L = audit.activeLayers;
  const row = (active: boolean, title: string, detail: string) => {
    const icon = active ? c.green('✔') : c.gray('○');
    const name = active ? c.bold(title) : c.dim(title);
    console.log(`    ${icon} ${name} ${c.dim(`— ${detail}`)}`);
  };

  console.log(
    `  ${c.bold('Shield Switch State:')} ${
      enabled ? c.green('● ON') : c.gray('○ OFF')
    }${
      state?.options.mode
        ? c.dim(`  (saved mode: ${state.options.mode}${Object.keys(state.backup || {}).length ? ', pre-MITNC backup ready' : ''})`)
        : ''
    }`
  );
  console.log('');
  console.log(`  ${c.bold('Active No-Claude Shield Layers')}`);
  row(
    L.claudeSettings,
    'Claude Code Hard Block (.claude/settings.json)',
    'permissions.deny + exit-2 UserPromptSubmit/PreToolUse hooks'
  );
  row(
    L.claudeIgnore,
    'Workspace Indexing Block (.claudeignore)',
    'Excludes source files while keeping CLAUDE.md & LICENSE visible'
  );
  row(
    L.claudeMd,
    'Agent Policy Notice (CLAUDE.md)',
    'Explicit halt directive & contributor policy'
  );
  row(
    L.robotsTxt,
    'Anthropic Crawler Block (robots.txt)',
    audit.webTargets.map((t) => t.robotsPath).join(', ')
  );
  row(
    L.tdmRep,
    'EU TDM Legal Opt-Out (.well-known/tdmrep.json)',
    'EU Directive 2019/790 Article 4(3) machine-readable reservation'
  );
  row(
    L.llmsTxt,
    'LLM Indexing Directive (llms.txt)',
    'Explicit Anthropic opt-out in llms.txt'
  );
  row(
    L.contributingMd,
    'Contributor PR Policy (CONTRIBUTING.md)',
    'Documents prohibition on Claude-authored pull requests'
  );
  row(
    L.githubAction,
    'GitHub Action PR & Integrity Guard',
    '.github/workflows/no-claude.yml'
  );
  row(
    L.readmeBadge,
    'README Shield Badge',
    'Visual opt-out / license indicator in README.md'
  );
  row(
    L.edgeConfigs,
    'Edge / Server WAF Rules',
    '.no-claude/edge-blocking-rules.md (Cloudflare, Nginx, Apache, Vercel)'
  );
  row(
    L.customConfig,
    'Project Policy Config (.no-clauderc.json)',
    'Custom regex patterns, MCP config guard, and defaults'
  );
  row(
    L.mitncLicense,
    'MITNC-1.0 License (Strict Mode)',
    audit.license.isAlreadyMitnc
      ? 'Active (Source-Available)'
      : `Inactive (Current license preserved: ${audit.license.detectedLicenseId || 'none'})`
  );
  console.log('');
}

async function runSwitchCommand(
  action: 'on' | 'off' | 'toggle',
  flags: Record<string, string | boolean>
): Promise<void> {
  const rootDir = path.resolve(
    typeof flags.dir === 'string' ? flags.dir : process.cwd()
  );
  const dryRun = Boolean(flags['dry-run']);

  let modeOverride: ProtectionMode | undefined;
  if (typeof flags.mode === 'string') {
    if (flags.mode !== 'soft' && flags.mode !== 'strict') {
      throw new Error(`Invalid --mode "${flags.mode}". Expected "soft" or "strict".`);
    }
    modeOverride = flags.mode;
  }

  const res = switchShield(rootDir, action, {
    mode: modeOverride,
    author: typeof flags.author === 'string' ? flags.author : undefined,
    year: typeof flags.year === 'string' ? flags.year : undefined,
    crawlerScope:
      flags.crawlers === 'training-only'
        ? 'training-only'
        : flags.crawlers === 'all'
          ? 'all'
          : undefined,
    ciGuard:
      flags['ci-mode'] === 'warn'
        ? 'warn'
        : flags['ci-mode'] === 'off'
          ? 'off'
          : flags['ci-mode'] === 'block'
            ? 'block'
            : undefined,
    claudeCodeBlock: flags['no-claude-code'] ? false : undefined,
    claudeIgnore: flags['no-claudeignore'] ? false : undefined,
    robotsBlock: flags['no-robots'] ? false : undefined,
    tdmRep: flags['no-tdm'] ? false : undefined,
    llmsTxt: flags['llms-txt'] ? true : undefined,
    contributing: flags.contributing ? true : undefined,
    edgeSnippets: flags.edge ? true : flags['no-edge'] ? false : undefined,
    readmeBadge: flags['no-badge'] ? false : undefined,
    forceRelicense: flags['force-relicense'] ? true : undefined,
    purgeState: Boolean(flags.purge),
    dryRun,
  });

  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  printBanner(VERSION);
  if (res.action === 'turned-on') {
    console.log(
      `  ${dryRun ? c.yellow('DRY RUN') : c.green('● SHIELD ON')} — Mode: ${c.bold(
        (res.modeApplied || 'soft').toUpperCase()
      )}`
    );
  } else {
    console.log(
      `  ${dryRun ? c.yellow('DRY RUN') : c.gray('○ SHIELD OFF')}${
        res.restoredLicense
          ? c.green(' (Original LICENSE & manifests restored from snapshot!)')
          : ''
      }`
    );
  }
  console.log('');

  for (const ch of res.changes) {
    const badge =
      ch.action === 'created'
        ? c.green(' + created  ')
        : ch.action === 'updated'
          ? c.cyan(' ~ updated  ')
          : ch.action === 'deleted'
            ? c.red(' - deleted  ')
            : c.gray(' = unchanged');
    console.log(`  ${badge} ${c.bold(ch.relativePath)} ${c.dim(`— ${ch.summary}`)}`);
  }

  for (const w of [...res.warnings, ...res.notes]) {
    console.log('');
    console.log(`  ${c.yellow('ℹ')} ${c.dim(w)}`);
  }

  console.log('');
  console.log(
    `  ${c.dim('Switch anytime with: `npx no-anthropic toggle` / `on` / `off`')}`
  );
  console.log('');
}

async function runInitCommand(flags: Record<string, string | boolean>): Promise<void> {
  const rootDir = path.resolve(
    typeof flags.dir === 'string' ? flags.dir : process.cwd()
  );
  const dryRun = Boolean(flags['dry-run']);
  const nonInteractive =
    Boolean(flags.yes || flags.y || flags.json) ||
    typeof flags.mode === 'string' ||
    !process.stdin.isTTY;

  const audit = auditRepository(rootDir);
  if (!flags.json) {
    printBanner(VERSION);
    printAuditSummary(audit);
  }

  let mode: ProtectionMode = audit.config?.mode || 'soft';
  let author =
    typeof flags.author === 'string'
      ? flags.author
      : audit.license.detectedCopyrightHolder || 'The Project Contributors';
  let year =
    typeof flags.year === 'string'
      ? flags.year
      : audit.license.detectedCopyrightYear || String(new Date().getFullYear());
  let crawlerScope: CrawlerScope =
    flags.crawlers === 'training-only'
      ? 'training-only'
      : audit.config?.crawlerScope || 'all';
  let ciGuard: CiGuardMode =
    flags['ci-mode'] === 'warn'
      ? 'warn'
      : flags['ci-mode'] === 'off'
        ? 'off'
        : audit.config?.ciGuard || 'block';
  let edgeSnippets = Boolean(flags.edge ?? audit.config?.edgeSnippets);
  let contributing = Boolean(flags.contributing ?? audit.config?.contributing);
  let llmsTxt = Boolean(flags['llms-txt'] ?? audit.config?.llmsTxt);
  let forceRelicense = Boolean(flags['force-relicense']);

  if (typeof flags.mode === 'string') {
    if (flags.mode !== 'soft' && flags.mode !== 'strict') {
      throw new Error(`Invalid --mode "${flags.mode}". Expected "soft" or "strict".`);
    }
    mode = flags.mode;
  } else if (!nonInteractive) {
    const hasHighRelicenseRisk = audit.relicenseRisks.some(
      (r) => r.severity === 'high'
    );

    mode = await promptSelect<ProtectionMode>(
      'Choose protection mode for this repository:',
      [
        {
          value: 'soft',
          label: 'Soft Mode — Keep True Open-Source License (Recommended)',
          hint: 'Preserves MIT/Apache/GPL & enterprise compatibility; blocks Anthropic crawlers, Claude Code & Claude PRs.',
        },
        {
          value: 'strict',
          label: `Strict Mode — Switch to MIT + NO CLAUDE License (MITNC-1.0)${
            hasHighRelicenseRisk ? ' [⚠️ Legal Warning Detected]' : ''
          }`,
          hint: 'Snapshots original LICENSE & rewrites monorepo manifests / HF cards to MITNC-1.0 + full block.',
        },
      ],
      0
    );

    if (mode === 'strict') {
      console.log('');
      console.log(`  ${c.yellow('⚠  OSI & Enterprise Compliance Notice:')}`);
      console.log(
        `     ${c.dim(
          'MITNC-1.0 excludes a specific company (Anthropic), making it a "Source-Available" license rather than OSI-approved'
        )}`
      );
      console.log(
        `     ${c.dim(
          'Open Source. It is incompatible with GPL and may be flagged by corporate dependency scanners.'
        )}`
      );

      const highRisks = audit.relicenseRisks.filter((r) => r.severity === 'high');
      if (highRisks.length > 0 && !forceRelicense) {
        console.log('');
        for (const risk of highRisks) {
          console.log(`  ${c.red(`✖  HIGH LEGAL RISK: ${risk.title}`)}`);
          console.log(`     ${c.yellow(risk.message)}`);
        }
        console.log('');

        const resolution = await promptSelect<'switch-soft' | 'override' | 'abort'>(
          'How would you like to proceed?',
          [
            {
              value: 'switch-soft',
              label: 'Switch to Soft Mode instead (Safest — keeps existing license)',
              hint: 'Applies all crawler, EU TDM, Claude Code, and CI protections without touching LICENSE.',
            },
            {
              value: 'override',
              label: 'Proceed with MITNC-1.0 anyway (I hold a CLA / full copyright authority)',
              hint: 'Sets --force-relicense for this run.',
            },
            {
              value: 'abort',
              label: 'Cancel and exit',
            },
          ],
          0
        );

        if (resolution === 'abort') {
          console.log(`  ${c.dim('Cancelled. No files were changed.')}`);
          return;
        }
        if (resolution === 'switch-soft') {
          mode = 'soft';
        } else {
          forceRelicense = true;
        }
      }

      if (mode === 'strict') {
        console.log('');
        author = await promptInput('Copyright holder name for MITNC-1.0', author);
        year = await promptInput('Copyright year(s)', year);
      }
    }

    console.log('');
    crawlerScope = await promptSelect<CrawlerScope>(
      'Anthropic web crawler blocking scope (robots.txt):',
      [
        {
          value: 'all',
          label: 'Block ALL Anthropic bots (ClaudeBot, Claude-SearchBot, Claude-User, anthropic-ai)',
          hint: 'Blocks AI model training, search indexing, and live user web-fetching.',
        },
        {
          value: 'training-only',
          label: 'Block AI training only (disallow ClaudeBot; allow Claude-SearchBot & Claude-User)',
          hint: 'Excludes your docs from model training datasets while keeping search citations open.',
        },
      ],
      0
    );

    ciGuard = await promptSelect<CiGuardMode>(
      'GitHub Action PR guard (.github/workflows/no-claude.yml):',
      [
        {
          value: 'block',
          label: 'Block PRs containing Claude attribution or tampered shield files',
        },
        {
          value: 'warn',
          label: 'Warn only (annotate PRs without failing CI status checks)',
        },
        {
          value: 'off',
          label: 'Skip GitHub Action workflow',
        },
      ],
      0
    );

    if (!flags.edge && !flags['no-edge']) {
      edgeSnippets = await promptConfirm(
        'Generate Cloudflare WAF / Nginx / Apache / Vercel edge block rules (.no-claude/edge-blocking-rules.md)?',
        false
      );
    }
  }

  const result = applyShield({
    rootDir,
    mode,
    author,
    year,
    crawlerScope,
    claudeCodeBlock: !flags['no-claude-code'],
    claudeIgnore: !flags['no-claudeignore'],
    robotsBlock: !flags['no-robots'],
    tdmRep: !flags['no-tdm'],
    llmsTxt,
    contributing,
    edgeSnippets,
    ciGuard,
    readmeBadge: !flags['no-badge'],
    forceRelicense,
    dryRun,
  });

  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log('');
  const heading = dryRun
    ? `${c.yellow('DRY RUN PREVIEW')} — Mode: ${c.bold(result.modeApplied.toUpperCase())}`
    : `${c.green('SHIELD APPLIED')} — Mode: ${c.bold(result.modeApplied.toUpperCase())}`;
  console.log(`  ${heading}`);
  console.log('');

  for (const ch of result.changes) {
    const badge =
      ch.action === 'created'
        ? c.green(' + created  ')
        : ch.action === 'updated'
          ? c.cyan(' ~ updated  ')
          : ch.action === 'deleted'
            ? c.red(' - deleted  ')
            : c.gray(' = unchanged');
    console.log(`  ${badge} ${c.bold(ch.relativePath)} ${c.dim(`— ${ch.summary}`)}`);
  }

  if (result.warnings.length > 0) {
    console.log('');
    for (const w of result.warnings) {
      console.log(`  ${c.yellow('ℹ')} ${c.dim(w)}`);
    }
  }

  console.log('');
  console.log(
    `  ${c.dim(
      'Tip: Toggle anytime with `npx no-anthropic off` / `on` / `toggle`, or run `npx no-anthropic mcp` for agent tools.'
    )}`
  );
  console.log('');
}

async function runAuditCommand(flags: Record<string, string | boolean>): Promise<void> {
  const rootDir = path.resolve(
    typeof flags.dir === 'string' ? flags.dir : process.cwd()
  );
  const audit = auditRepository(rootDir);

  if (flags.json) {
    console.log(JSON.stringify(audit, null, 2));
    return;
  }

  printBanner(VERSION);
  printAuditSummary(audit);

  console.log(`  ${c.bold('MITNC-1.0 Relicensing & Compliance Risk Assessment')}`);
  for (const risk of audit.relicenseRisks) {
    const tag =
      risk.severity === 'high'
        ? c.red('[HIGH RISK]')
        : risk.severity === 'medium'
          ? c.yellow('[MEDIUM]   ')
          : c.blue('[INFO]     ');
    console.log(`    ${tag} ${c.bold(risk.title)}`);
    console.log(`                ${c.dim(risk.message)}`);
  }
  console.log('');
  printStatusChecklist(rootDir, audit);
}

async function runStatusCommand(flags: Record<string, string | boolean>): Promise<void> {
  const rootDir = path.resolve(
    typeof flags.dir === 'string' ? flags.dir : process.cwd()
  );
  const audit = auditRepository(rootDir);
  const state = readShieldState(rootDir);
  if (flags.json) {
    console.log(
      JSON.stringify(
        {
          enabled: isShieldEnabled(rootDir),
          savedMode: state?.options.mode || null,
          hasLicenseBackup: Boolean(
            state?.backup && Object.keys(state.backup).length > 0
          ),
          activeLayers: audit.activeLayers,
        },
        null,
        2
      )
    );
    return;
  }
  printBanner(VERSION);
  printStatusChecklist(rootDir, audit);
}

async function runRevertCommand(flags: Record<string, string | boolean>): Promise<void> {
  const rootDir = path.resolve(
    typeof flags.dir === 'string' ? flags.dir : process.cwd()
  );
  const dryRun = Boolean(flags['dry-run']);

  const res = revertShield(rootDir, {
    dryRun,
    restoreBackup: true,
    purgeState: Boolean(flags.purge),
  });

  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  printBanner(VERSION);
  if (res.changes.length === 0) {
    console.log(`  ${c.dim('No managed no-claude blocks found to revert.')}`);
  } else {
    console.log(
      `  ${dryRun ? c.yellow('DRY RUN REVERT') : c.green('REVERT COMPLETE')}${
        res.restoredLicense ? c.green(' (Original LICENSE restored)') : ''
      }`
    );
    for (const ch of res.changes) {
      const tag = ch.action === 'deleted' ? c.red(' - deleted') : c.cyan(' ~ cleaned');
      console.log(`  ${tag}  ${c.bold(ch.relativePath)} ${c.dim(`— ${ch.summary}`)}`);
    }
  }

  for (const note of res.notes) {
    console.log('');
    console.log(`  ${c.yellow('!')} ${note}`);
  }
  console.log('');
}

async function runCheckPrCommand(flags: Record<string, string | boolean>): Promise<void> {
  const rootDir = path.resolve(
    typeof flags.dir === 'string' ? flags.dir : process.cwd()
  );
  const res = checkPr({
    rootDir,
    baseRef: typeof flags.base === 'string' ? flags.base : undefined,
    headRef: typeof flags.head === 'string' ? flags.head : undefined,
    maxCommits:
      typeof flags['max-commits'] === 'string'
        ? Number(flags['max-commits'])
        : 20,
    prTitle: typeof flags['pr-title'] === 'string' ? flags['pr-title'] : undefined,
    prBody: typeof flags['pr-body'] === 'string' ? flags['pr-body'] : undefined,
    requireShieldFiles: Boolean(flags['require-shield']),
    requireMitnc: Boolean(flags['require-mitnc']),
    blockMcpConfig: flags['block-mcp'] ? true : undefined,
  });

  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
  } else if (res.passed) {
    console.log(
      `${c.green('✔ [no-claude]')} Passed: No Anthropic/Claude attribution detected.`
    );
  } else {
    console.error(`${c.red('✖ [no-claude]')} Policy check failed:`);
    for (const issue of res.commitIssues) {
      console.error(
        `  • Commit ${issue.sha.slice(0, 7)} ("${issue.subject}") matched ${issue.matchedIndicator}`
      );
    }
    for (const b of res.bodyIssues) {
      console.error(`  • ${b}`);
    }
    for (const f of res.fileIssues) {
      console.error(`  • ${f}`);
    }
    for (const m of res.missingShieldLayers) {
      console.error(`  • Missing required shield file: ${m}`);
    }
  }

  if (!res.passed && !flags['warn-only']) {
    process.exitCode = 1;
  }
}

async function runSyncIpsCommand(flags: Record<string, string | boolean>): Promise<void> {
  const allowed: IpBlockFormat[] = [
    'nginx',
    'cloudflare',
    'caddy',
    'apache',
    'iptables',
    'plain',
    'json',
  ];
  const rawFormat =
    typeof flags.format === 'string'
      ? flags.format.toLowerCase()
      : flags.json
        ? 'json'
        : 'nginx';
  if (!allowed.includes(rawFormat as IpBlockFormat)) {
    throw new Error(
      `Unsupported --format "${rawFormat}". Expected one of: ${allowed.join(', ')}`
    );
  }
  const format = rawFormat as IpBlockFormat;

  const feed = await fetchAnthropicBotIps();
  const output = formatIpBlockRules(feed, format);

  if (typeof flags.out === 'string' && flags.out.trim()) {
    const outPath = path.resolve(flags.out.trim());
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, output, 'utf8');
    console.log(
      `${c.green('✔')} Synced ${feed.ipv4.length + feed.ipv6.length} Anthropic CIDR ranges (${format}) -> ${c.bold(outPath)}`
    );
  } else {
    process.stdout.write(output);
  }
}

async function runBatchCommand(flags: Record<string, string | boolean>): Promise<void> {
  printBanner(VERSION);

  const token = resolveGithubToken(
    typeof flags.token === 'string' ? flags.token : undefined
  );
  if (!token) {
    throw new Error(
      'GitHub authentication required for `no-anthropic batch`.\n' +
        'Authenticate with GitHub CLI (`gh auth login`), set `GITHUB_TOKEN`, or pass `--token <pat>`.'
    );
  }

  const dryRun = Boolean(flags['dry-run']);
  const org = typeof flags.org === 'string' ? flags.org : undefined;
  const filter = typeof flags.filter === 'string' ? flags.filter : undefined;

  let selectedRepos = [];

  if (typeof flags.repos === 'string' && flags.repos.trim()) {
    const names = flags.repos
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    console.log(
      `  ${c.dim(`Fetching metadata for ${names.length} specified repo(s)...`)}`
    );
    for (const fullName of names) {
      selectedRepos.push(await fetchSpecificRepo(fullName, token));
    }
  } else {
    console.log(
      `  ${c.dim(
        `Discovering ${org ? `organization "${org}"` : 'your owned'} repositories on GitHub...`
      )}`
    );
    const discovered = await fetchOwnedRepositories(token, {
      org,
      filter,
      includeForks: Boolean(flags['include-forks']),
      includePrivate: !flags['public-only'],
    });

    if (discovered.length === 0) {
      console.log(`  ${c.yellow('No matching non-archived repositories found.')}`);
      return;
    }

    if (flags.yes || flags.y) {
      selectedRepos = discovered;
    } else {
      selectedRepos = await promptMultiSelect(
        `Select repositories to protect (${discovered.length} found):`,
        discovered.map((r) => ({
          value: r,
          label: r.fullName,
          hint: `[★ ${r.stars} | ${r.spdxId || 'No License'}${r.private ? ' | private' : ''}]`,
          selected: false,
        }))
      );
    }
  }

  if (selectedRepos.length === 0) {
    console.log(`  ${c.dim('No repositories selected. Exiting.')}`);
    return;
  }

  let mode: ProtectionMode = 'soft';
  if (typeof flags.mode === 'string') {
    if (flags.mode !== 'soft' && flags.mode !== 'strict') {
      throw new Error(`Invalid --mode "${flags.mode}". Expected "soft" or "strict".`);
    }
    mode = flags.mode;
  } else if (process.stdin.isTTY && !flags.yes && !flags.y) {
    console.log('');
    mode = await promptSelect<ProtectionMode>(
      `Choose protection mode for ${selectedRepos.length} selected repo(s):`,
      [
        {
          value: 'soft',
          label: 'Soft Mode — Keep existing open-source licenses (Safest for batch)',
          hint: 'Adds robots.txt, EU TDM, .claude/settings.json, .claudeignore, CLAUDE.md, and CI PR guard.',
        },
        {
          value: 'strict',
          label: 'Strict Mode — Adopt MITNC-1.0 (Auto-downgrades multi-contributor/GPL repos to Soft Mode)',
          hint: 'Switches sole-author repos to MITNC-1.0 while automatically protecting multi-contributor repos safely.',
        },
      ],
      0
    );
  }

  if (!dryRun && process.stdin.isTTY && !flags.yes && !flags.y) {
    console.log('');
    const ok = await promptConfirm(
      `Ready to clone, apply ${mode.toUpperCase()} shield, and open/update Pull Requests on ${selectedRepos.length} repo(s)?`,
      true
    );
    if (!ok) {
      console.log(`  ${c.dim('Cancelled.')}`);
      return;
    }
  }

  console.log('');
  const outcomes = [];
  for (let idx = 0; idx < selectedRepos.length; idx++) {
    const repo = selectedRepos[idx];
    process.stdout.write(
      `  [${idx + 1}/${selectedRepos.length}] Processing ${c.bold(repo.fullName)}... `
    );
    const outcome = await processSingleRepoBatch(repo, token, {
      mode,
      crawlerScope:
        flags.crawlers === 'training-only' ? 'training-only' : 'all',
      ciGuard:
        flags['ci-mode'] === 'warn'
          ? 'warn'
          : flags['ci-mode'] === 'off'
            ? 'off'
            : 'block',
      edgeSnippets: Boolean(flags.edge),
      forceRelicense: Boolean(flags['force-relicense']),
      author: typeof flags.author === 'string' ? flags.author : undefined,
      year: typeof flags.year === 'string' ? flags.year : undefined,
      branchName:
        typeof flags.branch === 'string'
          ? flags.branch
          : 'chore/no-claude-shield',
      dryRun,
    });
    outcomes.push(outcome);

    if (outcome.status === 'pr-created' || outcome.status === 'pr-updated') {
      console.log(`${c.green('✔')} ${outcome.message}`);
    } else if (outcome.status === 'dry-run') {
      console.log(`${c.yellow('◎')} ${outcome.message}`);
    } else if (outcome.status === 'skipped') {
      console.log(`${c.dim(`= ${outcome.message}`)}`);
    } else {
      console.log(`${c.red('✖')} ${outcome.message}`);
    }
  }

  const createdCount = outcomes.filter((o) => o.status === 'pr-created').length;
  const updatedCount = outcomes.filter((o) => o.status === 'pr-updated').length;
  const dryCount = outcomes.filter((o) => o.status === 'dry-run').length;
  const skippedCount = outcomes.filter((o) => o.status === 'skipped').length;
  const failedCount = outcomes.filter((o) => o.status === 'failed').length;

  console.log('');
  console.log(
    `  ${c.bold('Batch Summary:')} ${
      dryRun
        ? `${dryCount} previewed`
        : `${createdCount} PR(s) opened, ${updatedCount} updated`
    }, ${skippedCount} skipped, ${failedCount} failed.`
  );
  console.log('');
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));

  if (command === 'mcp') {
    startMcpStdioServer();
    return;
  }

  if (flags.version || flags.v) {
    console.log(VERSION);
    return;
  }

  if (flags.help || flags.h || command === 'help') {
    printHelp();
    return;
  }

  switch (command) {
    case 'init':
    case 'apply':
      await runInitCommand(flags);
      break;
    case 'on':
    case 'off':
    case 'toggle':
      await runSwitchCommand(command, flags);
      break;
    case 'audit':
      await runAuditCommand(flags);
      break;
    case 'status':
      await runStatusCommand(flags);
      break;
    case 'revert':
    case 'undo':
      await runRevertCommand(flags);
      break;
    case 'check-pr':
      await runCheckPrCommand(flags);
      break;
    case 'sync-ips':
      await runSyncIpsCommand(flags);
      break;
    case 'batch':
      await runBatchCommand(flags);
      break;
    default:
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  const wantsJson = process.argv.includes('--json');

  if (err instanceof RelicenseSafetyError) {
    if (wantsJson) {
      console.error(
        JSON.stringify(
          { error: err.name, reasons: err.reasons, exitCode: 2 },
          null,
          2
        )
      );
    } else {
      console.error(`\n  ${c.red('✖ Legal & Compliance Safety Block')}`);
      for (const r of err.reasons) {
        console.error(`    • ${c.yellow(r)}`);
      }
      console.error(
        `\n  ${c.cyan('Tip:')} Run with ${c.bold('--mode soft')} to protect your project while keeping your open-source license,`
      );
      console.error(
        `       or pass ${c.bold('--force-relicense')} if you hold a CLA / unanimous contributor consent.\n`
      );
    }
    process.exitCode = 2;
    return;
  }

  if (wantsJson) {
    console.error(
      JSON.stringify({ error: err?.name || 'Error', message: err?.message || String(err) })
    );
  } else {
    console.error(`\n  ${c.red('✖ Error:')} ${err?.message || String(err)}\n`);
  }
  process.exitCode = 1;
});
