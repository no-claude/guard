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
import {
  captureBackupSnapshots,
  deleteShieldState,
  extractPersistedOptions,
  readShieldState,
  restoreBackupSnapshots,
  writeShieldState,
} from './state.js';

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
  /**
   * When true (default), saves toggle state and pre-MITNC backup snapshots in `.no-claude/state.json`.
   */
  persistState?: boolean;
}

export function isShieldEnabled(rootDir: string): boolean {
  const resolved = path.resolve(rootDir);
  const state = readShieldState(resolved);
  if (state !== null) return state.enabled;
  const audit = auditRepository(resolved);
  const L = audit.activeLayers;
  return Boolean(
    L.claudeSettings || L.claudeMd || L.claudeIgnore || L.mitncLicense || L.robotsTxt
  );
}

export function applyShield(options: ExtendedApplyOptions): ApplyResult {
  const rootDir = path.resolve(options.rootDir);
  const dryRun = Boolean(options.dryRun);
  const audit = auditRepository(rootDir);
  const rc = audit.config || {};
  const prevState = readShieldState(rootDir);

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

  let backup = prevState?.backup ? { ...prevState.backup } : {};

  // 1. Strict Mode: Capture pre-MITNC backup snapshots, write MITNC-1.0 LICENSE & update package manifests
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

    // Dry-run manifest discovery first to know exactly which files will be modified, then snapshot originals!
    const plannedManifests = updateAllManifestsForMitnc(rootDir, true)
      .filter((c) => c.action !== 'unchanged')
      .map((c) => c.relativePath);
    backup = captureBackupSnapshots(
      rootDir,
      [licenseRel, ...plannedManifests],
      backup
    );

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

  // 8. Persist state & snapshots for one-click `on` / `off` / `toggle`
  if (options.persistState !== false) {
    writeShieldState(
      rootDir,
      {
        version: 1,
        enabled: true,
        options: extractPersistedOptions(options, modeApplied),
        backup,
        updatedAt: new Date().toISOString(),
      },
      dryRun
    );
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

export interface RevertOptions {
  dryRun?: boolean;
  /** Restore pre-MITNC LICENSE & manifests if a snapshot exists in .no-claude/state.json (default: true) */
  restoreBackup?: boolean;
  /** Delete .no-claude/state.json completely instead of keeping remembered toggle options (default: false) */
  purgeState?: boolean;
}

/**
 * Cleanly disables/reverts technical blocks and restores original LICENSE/manifests if snapshotted.
 */
export function revertShield(
  rootDir: string,
  dryRunOrOptions: boolean | RevertOptions = false
): { changes: FileChange[]; notes: string[]; restoredLicense: boolean } {
  const opts: RevertOptions =
    typeof dryRunOrOptions === 'boolean'
      ? { dryRun: dryRunOrOptions, restoreBackup: true, purgeState: false }
      : dryRunOrOptions;

  const dryRun = Boolean(opts.dryRun);
  const restoreBackup = opts.restoreBackup !== false;
  const purgeState = Boolean(opts.purgeState);

  const resolved = path.resolve(rootDir);
  const audit = auditRepository(resolved);
  const state = readShieldState(resolved);
  const changes: FileChange[] = [];
  const notes: string[] = [];
  let restoredLicense = false;

  // 1. Remove technical shield layers first (so README badge is cleaned cleanly before/after snapshot restore)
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

  // 2. Restore original LICENSE & manifests from snapshot if Strict Mode was enabled via no-claude
  if (restoreBackup && state?.backup && Object.keys(state.backup).length > 0) {
    const restoredChanges = restoreBackupSnapshots(resolved, state.backup, dryRun);
    if (restoredChanges.length > 0) {
      changes.push(...restoredChanges);
      restoredLicense = true;
    }
  } else if (audit.license.isAlreadyMitnc) {
    notes.push(
      'Note: LICENSE is currently MITNC-1.0 without a saved pre-MITNC snapshot. To restore a prior license, run `git checkout HEAD~1 -- LICENSE package.json Cargo.toml pyproject.toml`.'
    );
  }

  // 3. Update or purge .no-claude/state.json
  if (purgeState) {
    const purged = deleteShieldState(resolved, dryRun);
    if (purged) changes.push(purged);
  } else if (state) {
    writeShieldState(
      resolved,
      {
        ...state,
        enabled: false,
        backup: restoredLicense ? {} : state.backup,
        updatedAt: new Date().toISOString(),
      },
      dryRun
    );
  }

  return { changes, notes, restoredLicense };
}

export interface ToggleResult {
  action: 'turned-on' | 'turned-off';
  enabled: boolean;
  modeApplied?: ProtectionMode;
  restoredLicense?: boolean;
  changes: FileChange[];
  warnings: string[];
  notes: string[];
}

/**
 * One-click switch: turn ON (reusing remembered options), turn OFF (restoring original LICENSE if backed up), or TOGGLE.
 */
export function switchShield(
  rootDir: string,
  action: 'on' | 'off' | 'toggle',
  overrides: Partial<ExtendedApplyOptions> & { purgeState?: boolean } = {}
): ToggleResult {
  const resolved = path.resolve(rootDir);
  const currentlyOn = isShieldEnabled(resolved);
  const targetOn =
    action === 'on' ? true : action === 'off' ? false : !currentlyOn;

  if (targetOn) {
    const saved = readShieldState(resolved)?.options;
    const merged: ExtendedApplyOptions = {
      rootDir: resolved,
      mode: overrides.mode ?? saved?.mode ?? 'soft',
      author: overrides.author ?? saved?.author,
      year: overrides.year ?? saved?.year,
      crawlerScope: overrides.crawlerScope ?? saved?.crawlerScope,
      claudeCodeBlock: overrides.claudeCodeBlock ?? saved?.claudeCodeBlock,
      claudeIgnore: overrides.claudeIgnore ?? saved?.claudeIgnore,
      robotsBlock: overrides.robotsBlock ?? saved?.robotsBlock,
      tdmRep: overrides.tdmRep ?? saved?.tdmRep,
      llmsTxt: overrides.llmsTxt ?? saved?.llmsTxt,
      contributing: overrides.contributing ?? saved?.contributing,
      edgeSnippets: overrides.edgeSnippets ?? saved?.edgeSnippets,
      ciGuard: overrides.ciGuard ?? saved?.ciGuard,
      readmeBadge: overrides.readmeBadge ?? saved?.readmeBadge,
      forceRelicense: overrides.forceRelicense ?? saved?.forceRelicense,
      dryRun: overrides.dryRun,
      autoDowngradeOnRisk: overrides.autoDowngradeOnRisk,
      persistState: true,
    };

    const res = applyShield(merged);
    return {
      action: 'turned-on',
      enabled: true,
      modeApplied: res.modeApplied,
      changes: res.changes,
      warnings: res.warnings,
      notes: [],
    };
  }

  const rev = revertShield(resolved, {
    dryRun: overrides.dryRun,
    restoreBackup: true,
    purgeState: overrides.purgeState,
  });

  return {
    action: 'turned-off',
    enabled: false,
    restoredLicense: rev.restoredLicense,
    changes: rev.changes,
    warnings: [],
    notes: rev.notes,
  };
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
        if (
          /(^|\/)\.mcp\.json$|(^|\/)\.claude\/settings\.local\.json$/i.test(f)
        ) {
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
