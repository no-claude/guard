import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  ApplyOptions,
  ApplyResult,
  CheckPrResult,
  CommitCheckIssue,
  FileChange,
  ProtectionMode,
} from './types.js';
import { auditRepository, loadProjectConfig } from './audit.js';
import { renderMitncLicense } from './licenses.js';
import { updateAllManifestsForMitnc } from './manifests.js';
import {
  applyClaudeIgnore,
  applyClaudeMd,
  applyClaudeSettings,
  applyContributingPolicy,
  applyEdgeSnippets,
  applyGithubWorkflow,
  applyReadmeBadge,
  applyRobotsAndTdm,
  revertClaudeIgnore,
  revertClaudeMd,
  revertClaudeSettings,
  revertContributingPolicy,
  revertEdgeSnippets,
  revertGithubWorkflow,
  revertReadmeBadge,
  revertRobotsAndTdm,
} from './generators.js';

export class RelicenseSafetyError extends Error {
  public readonly reasons: string[];

  constructor(reasons: string[]) {
    super(
      `Strict Mode (MITNC-1.0 relicensing) blocked by pre-flight legal/compliance checks:\n` +
        reasons.map((r) => `  - ${r}`).join('\n') +
        `\nUse Soft Mode (--mode soft) to keep your open-source license untouched, or pass --force-relicense if you hold full copyright / CLA authority.`
    );
    this.name = 'RelicenseSafetyError';
    this.reasons = reasons;
  }
}

export interface ExtendedApplyOptions extends ApplyOptions {
  /**
   * When true (used in multi-repo batch PRs), automatically downgrades a risky repo
   * from 'strict' to 'soft' mode instead of throwing, keeping batch runs 100% legally safe.
   */
  autoDowngradeOnRisk?: boolean;
}

export function applyShield(options: ExtendedApplyOptions): ApplyResult {
  const rootDir = path.resolve(options.rootDir);
  const dryRun = Boolean(options.dryRun);
  const audit = auditRepository(rootDir);
  const rc = audit.config || {};

  const changes: FileChange[] = [];
  const warnings: string[] = [];

  let modeApplied: ProtectionMode = options.mode;
  let downgradedFromStrict = false;
  let downgradeReason: string | undefined;

  if (options.mode === 'strict' && !audit.license.isAlreadyMitnc) {
    const highRisks = audit.relicenseRisks.filter((r) => r.severity === 'high');

    if (highRisks.length > 0 && !options.forceRelicense) {
      const reasons = highRisks.map((r) => `${r.title}: ${r.message}`);
      if (options.autoDowngradeOnRisk) {
        modeApplied = 'soft';
        downgradedFromStrict = true;
        downgradeReason = highRisks.map((r) => r.title).join('; ');
        warnings.push(
          `Auto-downgraded from Strict (MITNC-1.0) to Soft Mode due to: ${downgradeReason}`
        );
      } else {
        throw new RelicenseSafetyError(reasons);
      }
    }
  }

  // 1. Strict Mode: Write MITNC-1.0 LICENSE & update package manifests (including workspaces & HF cards)
  if (modeApplied === 'strict') {
    warnings.push(
      'Notice: MITNC-1.0 is a Source-Available license (not OSI-approved Open Source) and is incompatible with GPL.'
    );

    const holder =
      options.author?.trim() ||
      audit.license.detectedCopyrightHolder ||
      'The Project Contributors';
    const year =
      options.year?.trim() ||
      audit.license.detectedCopyrightYear ||
      String(new Date().getFullYear());

    const licenseRel = audit.license.licenseFilePath || 'LICENSE';
    const licenseFull = path.join(rootDir, licenseRel);
    const existed = fs.existsSync(licenseFull);
    const prev = existed ? fs.readFileSync(licenseFull, 'utf8') : '';
    const next = renderMitncLicense(year, holder);

    if (existed && prev === next) {
      changes.push({
        relativePath: licenseRel,
        action: 'unchanged',
        summary: `${licenseRel} already uses MITNC-1.0`,
      });
    } else {
      if (!dryRun) {
        fs.writeFileSync(licenseFull, next, 'utf8');
      }
      changes.push({
        relativePath: licenseRel,
        action: existed ? 'updated' : 'created',
        summary: `Applied MIT + NO CLAUDE License (MITNC-1.0) for Copyright (c) ${year} ${holder}`,
      });
    }

    const manifestChanges = updateAllManifestsForMitnc(rootDir, dryRun);
    changes.push(...manifestChanges);
  }

  // 2. Claude Code Blocker (.claude/settings.json + .claudeignore + CLAUDE.md)
  if (options.claudeCodeBlock !== false) {
    changes.push(applyClaudeSettings(rootDir, dryRun));
    if ((options.claudeIgnore ?? rc.claudeIgnore) !== false) {
      changes.push(applyClaudeIgnore(rootDir, dryRun));
    }
    changes.push(applyClaudeMd(rootDir, modeApplied, dryRun));
  }

  // 3. CONTRIBUTING.md policy (updates existing CONTRIBUTING.md automatically, or creates when enabled)
  const contribChange = applyContributingPolicy(
    rootDir,
    modeApplied,
    Boolean(options.contributing ?? rc.contributing),
    dryRun
  );
  if (contribChange) {
    changes.push(contribChange);
  }

  // 4. Web & Docs Crawler Block (robots.txt + .well-known/tdmrep.json + optional llms.txt)
  const enableRobots = options.robotsBlock !== false;
  const enableTdm = options.tdmRep !== false;
  const enableLlmsTxt = Boolean(options.llmsTxt ?? rc.llmsTxt);
  if (enableRobots || enableTdm || enableLlmsTxt) {
    const scope = options.crawlerScope || rc.crawlerScope || 'all';
    changes.push(
      ...applyRobotsAndTdm(
        rootDir,
        audit.webTargets,
        scope,
        enableRobots,
        enableTdm,
        enableLlmsTxt,
        dryRun
      )
    );
  }

  // 5. Optional Edge WAF / Server Blocking Snippets
  if (options.edgeSnippets ?? rc.edgeSnippets) {
    changes.push(applyEdgeSnippets(rootDir, dryRun));
  }

  // 6. GitHub Action CI Guard
  const ciMode = options.ciGuard ?? rc.ciGuard ?? 'block';
  const wfChange = applyGithubWorkflow(rootDir, ciMode, modeApplied, dryRun);
  if (wfChange) {
    changes.push(wfChange);
  }

  // 7. README Badge (frontmatter-safe)
  if ((options.readmeBadge ?? rc.readmeBadge) !== false) {
    const badgeChange = applyReadmeBadge(rootDir, modeApplied, dryRun);
    if (badgeChange) {
      changes.push(badgeChange);
    }
  }

  return {
    modeApplied,
    downgradedFromStrict,
    downgradeReason,
    audit,
    changes,
    warnings,
  };
}

/**
 * Cleanly reverts technical blocks managed by no-claude.
 */
export function revertShield(
  rootDir: string,
  dryRun = false
): { changes: FileChange[]; notes: string[] } {
  const resolved = path.resolve(rootDir);
  const audit = auditRepository(resolved);
  const changes: FileChange[] = [];
  const notes: string[] = [];

  for (const c of [
    revertClaudeSettings(resolved, dryRun),
    revertClaudeIgnore(resolved, dryRun),
    revertClaudeMd(resolved, dryRun),
    revertContributingPolicy(resolved, dryRun),
    ...revertRobotsAndTdm(resolved, audit.webTargets, dryRun),
    revertEdgeSnippets(resolved, dryRun),
    revertGithubWorkflow(resolved, dryRun),
    revertReadmeBadge(resolved, dryRun),
  ]) {
    if (c) changes.push(c);
  }

  if (audit.license.isAlreadyMitnc) {
    notes.push(
      'Note: LICENSE is currently MITNC-1.0. To restore your previous license and manifest metadata, run `git checkout HEAD~1 -- LICENSE package.json Cargo.toml pyproject.toml` or choose a new OSI license explicitly.'
    );
  }

  return { changes, notes };
}

const CLAUDE_ATTRIBUTION_PATTERNS: { label: string; regex: RegExp }[] = [
  {
    label: 'Co-Authored-By: Claude trailer',
    regex: /Co-Authored-By:\s*Claude/i,
  },
  {
    label: 'Anthropic noreply email (<noreply@anthropic.com>)',
    regex: /noreply@anthropic\.com/i,
  },
  {
    label: 'Generated with Claude Code marker',
    regex: /Generated with \[?Claude Code\]?/i,
  },
  {
    label: 'Claude robot signature',
    regex: /🤖\s*Generated with Claude/i,
  },
];

export interface CheckPrOptions {
  rootDir: string;
  baseRef?: string;
  headRef?: string;
  maxCommits?: number;
  prTitle?: string;
  prBody?: string;
  requireShieldFiles?: boolean;
  requireMitnc?: boolean;
  blockMcpConfig?: boolean;
  extraPatterns?: string[];
}

export function checkPr(options: CheckPrOptions): CheckPrResult {
  const rootDir = path.resolve(options.rootDir);
  const rc = loadProjectConfig(rootDir) || {};
  const commitIssues: CommitCheckIssue[] = [];
  const bodyIssues: string[] = [];
  const fileIssues: string[] = [];
  const missingShieldLayers: string[] = [];

  const patterns = [...CLAUDE_ATTRIBUTION_PATTERNS];
  const mergedExtras = [
    ...(rc.extraPatterns || []),
    ...(options.extraPatterns || []),
  ];
  for (const rawPattern of mergedExtras) {
    try {
      patterns.push({
        label: `Custom pattern /${rawPattern}/i`,
        regex: new RegExp(rawPattern, 'i'),
      });
    } catch {
      // ignore invalid user regex
    }
  }

  try {
    const args = options.baseRef
      ? [
          'log',
          `${options.baseRef}..${options.headRef || 'HEAD'}`,
          '--format=%H%x1f%an <%ae>%x1f%s%x1f%B%x1e',
        ]
      : [
          'log',
          '-n',
          String(options.maxCommits || 20),
          '--format=%H%x1f%an <%ae>%x1f%s%x1f%B%x1e',
        ];

    const rawLog = execFileSync('git', args, {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });

    for (const record of rawLog.split('\x1e')) {
      if (!record.trim()) continue;
      const [sha, author, subject, body] = record.trim().split('\x1f');
      const combined = `${author}\n${body || ''}`;
      for (const p of patterns) {
        if (p.regex.test(combined)) {
          commitIssues.push({
            sha: sha.trim(),
            subject: (subject || '').trim(),
            author: (author || '').trim(),
            matchedIndicator: p.label,
          });
          break;
        }
      }
    }
  } catch {
    // Not a git repo or empty commit history
  }

  const prText = `${options.prTitle || ''}\n${options.prBody || ''}`;
  if (prText.trim()) {
    for (const p of patterns) {
      if (p.regex.test(prText)) {
        bodyIssues.push(`PR title/description contains ${p.label}`);
      }
    }
  }

  const shouldBlockMcp = Boolean(options.blockMcpConfig ?? rc.blockMcpConfig);
  if (shouldBlockMcp) {
    try {
      const diffArgs = options.baseRef
        ? ['diff', '--name-only', `${options.baseRef}..${options.headRef || 'HEAD'}`]
        : ['ls-files'];
      const files = execFileSync('git', diffArgs, {
        cwd: rootDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .split(/\r?\n/)
        .filter(Boolean);

      for (const f of files) {
        if (/(^|\/)\.mcp\.json$|(^|\/)\.claude\/settings\.local\.json$/i.test(f)) {
          fileIssues.push(`Blocked agent config file detected: ${f}`);
        }
      }
    } catch {
      // ignore
    }
  }

  if (options.requireShieldFiles) {
    if (!fs.existsSync(path.join(rootDir, '.claude/settings.json'))) {
      missingShieldLayers.push('.claude/settings.json');
    }
    if (!fs.existsSync(path.join(rootDir, 'CLAUDE.md'))) {
      missingShieldLayers.push('CLAUDE.md');
    }
  }

  if (options.requireMitnc) {
    const audit = auditRepository(rootDir);
    if (!audit.license.isAlreadyMitnc) {
      missingShieldLayers.push('LICENSE (MITNC-1.0)');
    }
  }

  const passed =
    commitIssues.length === 0 &&
    bodyIssues.length === 0 &&
    fileIssues.length === 0 &&
    missingShieldLayers.length === 0;

  return {
    passed,
    commitIssues,
    bodyIssues,
    fileIssues,
    missingShieldLayers,
  };
}
