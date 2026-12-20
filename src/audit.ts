import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  ActiveProtectionLayers,
  ContributorInfo,
  DetectedEcosystem,
  LicenseAudit,
  NoClaudeConfig,
  RelicenseRisk,
  RepoAuditReport,
  WebTarget,
} from './types.js';
import {
  extractCopyrightFromText,
  identifyLicenseFromText,
} from './licenses.js';

const LICENSE_CANDIDATES = [
  'LICENSE',
  'LICENSE.md',
  'LICENSE.txt',
  'LICENCE',
  'LICENCE.md',
  'LICENCE.txt',
  'COPYING',
  'COPYING.md',
  'COPYING.txt',
];

const BOT_PATTERNS = [
  /\[bot\]/i,
  /^dependabot$/i,
  /^renovate$/i,
  /^github-actions$/i,
  /^semantic-release-bot$/i,
  /^greenkeeper$/i,
  /^snyk-bot$/i,
  /^allcontributors$/i,
  /^codecov-commenter$/i,
  /noreply@anthropic\.com$/i,
  /^claude$/i,
];

function safeGit(rootDir: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

export function loadProjectConfig(rootDir: string): NoClaudeConfig | null {
  const cfgPath = path.join(rootDir, '.no-clauderc.json');
  if (!fs.existsSync(cfgPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (parsed && typeof parsed === 'object') {
      return parsed as NoClaudeConfig;
    }
  } catch {
    // Ignore invalid JSON; surface cleanly if needed
  }
  return null;
}

export function detectGitAuthorName(rootDir: string): string | null {
  const localName = safeGit(rootDir, ['config', 'user.name']);
  if (localName) return localName;
  return null;
}

export function getHumanContributors(rootDir: string): ContributorInfo[] {
  const out = safeGit(rootDir, ['shortlog', '-sne', 'HEAD']);
  if (!out) return [];

  const rawEntries: ContributorInfo[] = [];
  for (const line of out.split(/\r?\n/)) {
    const match = line.trim().match(/^(\d+)\s+(.+?)\s+<([^>]+)>$/);
    if (!match) continue;
    const commits = Number(match[1]);
    const name = match[2].trim();
    const email = match[3].trim().toLowerCase();

    const isBot = BOT_PATTERNS.some(
      (rx) => rx.test(name) || rx.test(email)
    );
    if (isBot) continue;

    rawEntries.push({ name, email, commits });
  }

  // Merge entries sharing identical email OR identical normalized name (e.g. laptop email + GitHub web noreply email)
  const merged: ContributorInfo[] = [];
  for (const entry of rawEntries) {
    const normName = entry.name.toLowerCase().replace(/\s+/g, ' ');
    const ghHandleMatch = entry.email.match(
      /^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/i
    );
    const ghHandle = ghHandleMatch ? ghHandleMatch[1].toLowerCase() : null;

    const existing = merged.find((m) => {
      const mNormName = m.name.toLowerCase().replace(/\s+/g, ' ');
      if (m.email === entry.email) return true;
      if (mNormName === normName && normName.length >= 2) return true;
      if (ghHandle && mNormName === ghHandle) return true;
      const mGhMatch = m.email.match(
        /^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/i
      );
      if (mGhMatch && mGhMatch[1].toLowerCase() === normName) return true;
      return false;
    });

    if (existing) {
      existing.commits += entry.commits;
    } else {
      merged.push({ ...entry });
    }
  }

  merged.sort((a, b) => b.commits - a.commits);
  return merged;
}

export function isHuggingFaceCardReadme(readmeContent: string): boolean {
  const fmMatch = readmeContent.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!fmMatch) return false;
  const fm = fmMatch[1];
  return /^\s*(?:datasets|pipeline_tag|task_categories|base_model|library_name|model-index|widget|license_name)\s*:/m.test(
    fm
  );
}

export function detectEcosystems(rootDir: string): DetectedEcosystem[] {
  const ecosystems: DetectedEcosystem[] = [];
  const exists = (rel: string) => fs.existsSync(path.join(rootDir, rel));

  if (exists('package.json')) ecosystems.push('node');
  if (exists('Cargo.toml')) ecosystems.push('rust');
  if (exists('pyproject.toml') || exists('setup.py')) ecosystems.push('python');
  if (exists('composer.json')) ecosystems.push('composer');
  if (exists('go.mod')) ecosystems.push('go');

  try {
    const entries = fs.readdirSync(rootDir);
    if (entries.some((e) => e.endsWith('.gemspec')) || exists('Gemfile')) {
      ecosystems.push('ruby');
    }
  } catch {
    // ignore
  }

  const readmePath = path.join(rootDir, 'README.md');
  if (fs.existsSync(readmePath)) {
    try {
      const content = fs.readFileSync(readmePath, 'utf8');
      if (isHuggingFaceCardReadme(content)) {
        ecosystems.push('huggingface');
      }
    } catch {
      // ignore
    }
  }

  if (detectWebTargets(rootDir, false).length > 0) {
    ecosystems.push('docs-web');
  }

  return ecosystems;
}

export function detectWebTargets(
  rootDir: string,
  includeFallbackRoot = true
): WebTarget[] {
  const targets: WebTarget[] = [];
  const exists = (rel: string) => fs.existsSync(path.join(rootDir, rel));
  const hasAnyFile = (prefixes: string[]) => {
    try {
      const files = fs.readdirSync(rootDir);
      return files.some((f) => prefixes.some((p) => f.startsWith(p)));
    } catch {
      return false;
    }
  };

  if (exists('docs/.vitepress')) {
    targets.push({
      framework: 'VitePress (docs/)',
      robotsPath: 'docs/public/robots.txt',
      wellKnownDir: 'docs/public/.well-known',
      staticRootDir: 'docs/public',
    });
  } else if (exists('.vitepress')) {
    targets.push({
      framework: 'VitePress',
      robotsPath: 'public/robots.txt',
      wellKnownDir: 'public/.well-known',
      staticRootDir: 'public',
    });
  }

  if (hasAnyFile(['docusaurus.config.'])) {
    targets.push({
      framework: 'Docusaurus',
      robotsPath: 'static/robots.txt',
      wellKnownDir: 'static/.well-known',
      staticRootDir: 'static',
    });
  }

  if (hasAnyFile(['next.config.'])) {
    targets.push({
      framework: 'Next.js',
      robotsPath: 'public/robots.txt',
      wellKnownDir: 'public/.well-known',
      staticRootDir: 'public',
    });
  } else if (hasAnyFile(['nuxt.config.'])) {
    targets.push({
      framework: 'Nuxt',
      robotsPath: 'public/robots.txt',
      wellKnownDir: 'public/.well-known',
      staticRootDir: 'public',
    });
  } else if (hasAnyFile(['astro.config.'])) {
    targets.push({
      framework: 'Astro',
      robotsPath: 'public/robots.txt',
      wellKnownDir: 'public/.well-known',
      staticRootDir: 'public',
    });
  } else if (hasAnyFile(['vite.config.']) && exists('public')) {
    targets.push({
      framework: 'Vite',
      robotsPath: 'public/robots.txt',
      wellKnownDir: 'public/.well-known',
      staticRootDir: 'public',
    });
  } else if (hasAnyFile(['svelte.config.'])) {
    targets.push({
      framework: 'SvelteKit',
      robotsPath: 'static/robots.txt',
      wellKnownDir: 'static/.well-known',
      staticRootDir: 'static',
    });
  } else if (
    exists('hugo.toml') ||
    exists('hugo.yaml') ||
    exists('hugo.json')
  ) {
    targets.push({
      framework: 'Hugo',
      robotsPath: 'static/robots.txt',
      wellKnownDir: 'static/.well-known',
      staticRootDir: 'static',
    });
  } else if (exists('mkdocs.yml') || exists('mkdocs.yaml')) {
    targets.push({
      framework: 'MkDocs',
      robotsPath: 'docs/robots.txt',
      wellKnownDir: 'docs/.well-known',
      staticRootDir: 'docs',
    });
  } else if (
    exists('public') &&
    fs.statSync(path.join(rootDir, 'public')).isDirectory()
  ) {
    targets.push({
      framework: 'Static / public/',
      robotsPath: 'public/robots.txt',
      wellKnownDir: 'public/.well-known',
      staticRootDir: 'public',
    });
  } else if (
    exists('static') &&
    fs.statSync(path.join(rootDir, 'static')).isDirectory()
  ) {
    targets.push({
      framework: 'Static / static/',
      robotsPath: 'static/robots.txt',
      wellKnownDir: 'static/.well-known',
      staticRootDir: 'static',
    });
  }

  // Deduplicate by robotsPath
  const seen = new Set<string>();
  const unique = targets.filter((t) => {
    if (seen.has(t.robotsPath)) return false;
    seen.add(t.robotsPath);
    return true;
  });

  if (unique.length === 0 && includeFallbackRoot) {
    unique.push({
      framework: 'Repository Root / GitHub Pages',
      robotsPath: 'robots.txt',
      wellKnownDir: '.well-known',
      staticRootDir: '.',
    });
  }

  return unique;
}

function extractManifestFallbackMeta(rootDir: string): {
  licenseId: string | null;
  author: string | null;
} {
  let licenseId: string | null = null;
  let author: string | null = null;

  const pkgPath = path.join(rootDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      if (typeof pkg.license === 'string' && pkg.license.trim()) {
        licenseId = pkg.license.trim();
      }
      if (typeof pkg.author === 'string' && pkg.author.trim()) {
        author = pkg.author
          .replace(/<[^>]+>/g, '')
          .replace(/\([^)]+\)/g, '')
          .trim();
      } else if (pkg.author && typeof pkg.author.name === 'string') {
        author = pkg.author.name.trim();
      }
    } catch {
      // ignore malformed JSON
    }
  }

  const cargoPath = path.join(rootDir, 'Cargo.toml');
  if (fs.existsSync(cargoPath)) {
    try {
      const content = fs.readFileSync(cargoPath, 'utf8');
      if (!licenseId) {
        const licMatch = content.match(/^\s*license\s*=\s*"([^"]+)"/m);
        if (licMatch) licenseId = licMatch[1].trim();
      }
      if (!author) {
        const authMatch = content.match(/^\s*authors\s*=\s*\[\s*"([^"]+)"/m);
        if (authMatch) {
          author = authMatch[1].replace(/<[^>]+>/g, '').trim();
        }
      }
    } catch {
      // ignore
    }
  }

  const pyPath = path.join(rootDir, 'pyproject.toml');
  if (fs.existsSync(pyPath)) {
    try {
      const content = fs.readFileSync(pyPath, 'utf8');
      if (!licenseId) {
        const licMatch =
          content.match(/^\s*license\s*=\s*"([^"]+)"/m) ||
          content.match(/^\s*license\s*=\s*\{\s*text\s*=\s*"([^"]+)"/m);
        if (licMatch) licenseId = licMatch[1].trim();
      }
      if (!author) {
        const authMatch = content.match(
          /^\s*authors\s*=\s*\[\s*\{\s*name\s*=\s*"([^"]+)"/m
        );
        if (authMatch) author = authMatch[1].trim();
      }
    } catch {
      // ignore
    }
  }

  // Fallback for Hugging Face README YAML frontmatter
  if (!licenseId) {
    const readmePath = path.join(rootDir, 'README.md');
    if (fs.existsSync(readmePath)) {
      try {
        const raw = fs.readFileSync(readmePath, 'utf8');
        const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
        if (fmMatch) {
          const fm = fmMatch[1];
          const licName = fm.match(/^\s*license_name\s*:\s*["']?([^"'\r\n]+)["']?/m);
          const lic = fm.match(/^\s*license\s*:\s*["']?([^"'\r\n]+)["']?/m);
          if (licName && /mitnc/i.test(licName[1])) {
            licenseId = 'LicenseRef-MITNC-1.0';
          } else if (lic) {
            licenseId = lic[1].trim();
          }
        }
      } catch {
        // ignore
      }
    }
  }

  return { licenseId, author };
}

export function auditLicense(rootDir: string): LicenseAudit {
  let licenseFilePath: string | null = null;
  for (const candidate of LICENSE_CANDIDATES) {
    const full = path.join(rootDir, candidate);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      licenseFilePath = candidate;
      break;
    }
  }

  const manifestMeta = extractManifestFallbackMeta(rootDir);
  const gitAuthor = detectGitAuthorName(rootDir);

  if (licenseFilePath) {
    const text = fs.readFileSync(path.join(rootDir, licenseFilePath), 'utf8');
    const identified = identifyLicenseFromText(text);
    const copyright = extractCopyrightFromText(text);

    return {
      detectedLicenseId: identified.id,
      licenseFilePath,
      isGplFamily: identified.isGplFamily,
      isOsiApproved: identified.isOsiApproved,
      isAlreadyMitnc: identified.isAlreadyMitnc,
      detectedCopyrightHolder:
        copyright.holder || manifestMeta.author || gitAuthor,
      detectedCopyrightYear: copyright.year || String(new Date().getFullYear()),
    };
  }

  const fallbackId = manifestMeta.licenseId;
  const isGpl = fallbackId ? /GPL/i.test(fallbackId) : false;
  const isMitnc = fallbackId ? /MITNC/i.test(fallbackId) : false;
  const isOsi = fallbackId
    ? /^(MIT|Apache-2\.0|BSD-[23]-Clause|ISC|MPL-2\.0|U?GPL.*|Unlicense)$/i.test(
        fallbackId
      )
    : false;

  return {
    detectedLicenseId: fallbackId,
    licenseFilePath: null,
    isGplFamily: isGpl,
    isOsiApproved: isOsi,
    isAlreadyMitnc: isMitnc,
    detectedCopyrightHolder: manifestMeta.author || gitAuthor,
    detectedCopyrightYear: String(new Date().getFullYear()),
  };
}

export function detectActiveLayers(
  rootDir: string,
  webTargets: WebTarget[],
  isAlreadyMitnc: boolean
): ActiveProtectionLayers {
  const exists = (rel: string) => fs.existsSync(path.join(rootDir, rel));
  const readSafe = (rel: string) =>
    exists(rel) ? fs.readFileSync(path.join(rootDir, rel), 'utf8') : '';

  const claudeSettingsRaw = readSafe('.claude/settings.json');
  const claudeSettings =
    claudeSettingsRaw.includes('[no-claude]') ||
    (claudeSettingsRaw.includes('"Read(**)"') &&
      claudeSettingsRaw.includes('"Edit(**)"'));

  const claudeIgnoreRaw = readSafe('.claudeignore');
  const claudeIgnore =
    claudeIgnoreRaw.includes('no-claude:start') ||
    /^\*$/m.test(claudeIgnoreRaw);

  const claudeMdRaw = readSafe('CLAUDE.md');
  const claudeMd =
    claudeMdRaw.includes('<!-- no-claude:start -->') ||
    /prohibits Anthropic Claude/i.test(claudeMdRaw);

  const robotsTxt = webTargets.some((t) => {
    const content = readSafe(t.robotsPath);
    return (
      content.includes('no-claude:start') ||
      (/User-agent:\s*ClaudeBot/i.test(content) &&
        /Disallow:\s*\//i.test(content))
    );
  });

  const tdmRep = webTargets.some((t) =>
    exists(path.posix.join(t.wellKnownDir, 'tdmrep.json'))
  );

  const llmsTxt = webTargets.some((t) => {
    const rel =
      t.staticRootDir === '.'
        ? 'llms.txt'
        : path.posix.join(t.staticRootDir, 'llms.txt');
    return readSafe(rel).includes('no-claude:start');
  });

  const contributingRaw = readSafe('CONTRIBUTING.md');
  const contributingMd = contributingRaw.includes('no-claude:start');

  const edgeConfigs = exists('.no-claude/edge-blocking-rules.md');
  const githubAction = exists('.github/workflows/no-claude.yml');

  const readmeCandidates = ['README.md', 'readme.md', 'README.MD'];
  const readmeRaw =
    readmeCandidates.map(readSafe).find((s) => s.length > 0) || '';
  const readmeBadge =
    readmeRaw.includes('no-claude-badge:start') ||
    readmeRaw.includes('License-MITNC--1.0');

  const customConfig = exists('.no-clauderc.json');

  return {
    mitncLicense: isAlreadyMitnc,
    claudeSettings,
    claudeIgnore,
    claudeMd,
    robotsTxt,
    tdmRep,
    llmsTxt,
    contributingMd,
    edgeConfigs,
    githubAction,
    readmeBadge,
    customConfig,
  };
}

export function auditRepository(rootDir: string): RepoAuditReport {
  const resolvedRoot = path.resolve(rootDir);
  const repoName = path.basename(resolvedRoot);
  const isGitRepo =
    fs.existsSync(path.join(resolvedRoot, '.git')) ||
    safeGit(resolvedRoot, ['rev-parse', '--is-inside-work-tree']) === 'true';

  const ecosystems = detectEcosystems(resolvedRoot);
  const webTargets = detectWebTargets(resolvedRoot, true);
  const license = auditLicense(resolvedRoot);
  const contributors = isGitRepo ? getHumanContributors(resolvedRoot) : [];
  const hasMultipleHumanContributors = contributors.length > 1;
  const activeLayers = detectActiveLayers(
    resolvedRoot,
    webTargets,
    license.isAlreadyMitnc
  );
  const config = loadProjectConfig(resolvedRoot);

  const relicenseRisks: RelicenseRisk[] = [
    {
      code: 'NON_OSI_SOURCE_AVAILABLE',
      severity: 'info',
      title: 'MITNC-1.0 is Source-Available (Not OSI-Approved Open Source)',
      message:
        'MITNC-1.0 excludes a specific entity (Anthropic), which conflicts with Open Source Definition #5 (No Discrimination). Corporate compliance scanners may flag it as non-standard/proprietary, and it cannot be combined into GPL projects.',
    },
  ];

  if (license.isGplFamily) {
    relicenseRisks.push({
      code: 'GPL_INCOMPATIBLE',
      severity: 'high',
      title: `Existing ${license.detectedLicenseId} License is Incompatible with MITNC-1.0`,
      message:
        'GPL/AGPL/LGPL forbid adding field-of-use or entity-specific restrictions ("further restrictions"). Use Soft Mode to block Claude crawlers and Claude Code without breaking your GPL license.',
    });
  } else if (
    license.detectedLicenseId &&
    !license.isAlreadyMitnc &&
    license.detectedLicenseId !== 'MIT'
  ) {
    relicenseRisks.push({
      code: 'EXISTING_NON_MIT_LICENSE',
      severity: 'medium',
      title: `Replacing Existing ${license.detectedLicenseId} License`,
      message: `Your project currently uses ${license.detectedLicenseId} (e.g., patent clauses in Apache-2.0 differ from MIT-based MITNC-1.0). Review whether Soft Mode better preserves your current terms.`,
    });
  }

  if (hasMultipleHumanContributors) {
    const topNames = contributors
      .slice(0, 4)
      .map((c) => `${c.name} (${c.commits})`)
      .join(', ');
    relicenseRisks.push({
      code: 'MULTI_CONTRIBUTOR_NO_CLA',
      severity: 'high',
      title: `${contributors.length} Human Contributors Detected in Git History`,
      message: `Contributors found: ${topNames}${contributors.length > 4 ? ', ...' : ''}. Without a signed CLA or explicit consent from every past contributor, you cannot legally relicense their prior contributions to MITNC-1.0. Soft Mode is strongly recommended.`,
    });
  }

  return {
    rootDir: resolvedRoot,
    repoName,
    isGitRepo,
    ecosystems,
    webTargets,
    license,
    contributors,
    hasMultipleHumanContributors,
    relicenseRisks,
    activeLayers,
    config,
  };
}
