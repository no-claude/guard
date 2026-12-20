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
import { auditRepository } from './audit.js';
import { renderMitncLicense } from './licenses.js';
import { updateAllManifestsForMitnc } from './manifests.js';
import {
  applyClaudeMd,
  applyClaudeSettings,
  applyEdgeSnippets,
  applyGithubWorkflow,
  applyReadmeBadge,
  applyRobotsAndTdm,
  revertClaudeMd,
  revertClaudeSettings,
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

  // 1. Strict Mode: Write MITNC-1.0 LICENSE & update package manifests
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

  // 2. Claude Code Blocker (.claude/settings.json + CLAUDE.md)
  if (options.claudeCodeBlock !== false) {
    changes.push(applyClaudeSettings(rootDir, dryRun));
    changes.push(applyClaudeMd(rootDir, modeApplied, dryRun));
  }

  // 3. Web & Docs Crawler Block (robots.txt + .well-known/tdmrep.json)
  const enableRobots = options.robotsBlock !== false;
  const enableTdm = options.tdmRep !== false;
  if (enableRobots || enableTdm) {
    const scope = options.crawlerScope || 'all';
    changes.push(
      ...applyRobotsAndTdm(
        rootDir,
        audit.webTargets,
        scope,
        enableRobots,
        enableTdm,
        dryRun
      )
    );
  }

  // 4. Optional Edge WAF / Server Blocking Snippets
  if (options.edgeSnippets) {
    changes.push(applyEdgeSnippets(rootDir, dryRun));
  }

  // 5. GitHub Action CI Guard
  const ciMode = options.ciGuard ?? 'block';
  const wfChange = applyGithubWorkflow(rootDir, ciMode, modeApplied, dryRun);
  if (wfChange) {
    changes.push(wfChange);
  }

  // 6. README Badge
  if (options.readmeBadge !== false) {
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
 * Note: Does not guess/overwrite LICENSE back automatically (advises `git checkout LICENSE` if strict mode was used).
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
    revertClaudeMd(resolved, dryRun),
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
}

export function checkPr(options: CheckPrOptions): CheckPrResult {
  const rootDir = path.resolve(options.rootDir);
  const commitIssues: CommitCheckIssue[] = [];
  const bodyIssues: string[] = [];
  const missingShieldLayers: string[] = [];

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
      for (const p of CLAUDE_ATTRIBUTION_PATTERNS) {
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
    for (const p of CLAUDE_ATTRIBUTION_PATTERNS) {
      if (p.regex.test(prText)) {
        bodyIssues.push(`PR title/description contains ${p.label}`);
      }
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
    missingShieldLayers.length === 0;

  return {
    passed,
    commitIssues,
    bodyIssues,
    missingShieldLayers,
  };
}
