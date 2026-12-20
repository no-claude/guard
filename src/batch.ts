import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { CiGuardMode, CrawlerScope, ProtectionMode } from './types.js';
import { applyShield } from './shield.js';

export interface GithubRepoSummary {
  fullName: string;
  name: string;
  owner: string;
  defaultBranch: string;
  private: boolean;
  fork: boolean;
  archived: boolean;
  stars: number;
  spdxId: string | null;
  cloneUrl: string;
  htmlUrl: string;
}

export interface BatchOptions {
  token?: string;
  org?: string;
  repos?: string[];
  filter?: string;
  includeForks?: boolean;
  includePrivate?: boolean;
  mode: ProtectionMode;
  crawlerScope?: CrawlerScope;
  ciGuard?: CiGuardMode;
  edgeSnippets?: boolean;
  readmeBadge?: boolean;
  forceRelicense?: boolean;
  branchName?: string;
  author?: string;
  year?: string;
  dryRun?: boolean;
}

export interface BatchRepoOutcome {
  repo: string;
  status: 'pr-created' | 'pr-updated' | 'dry-run' | 'skipped' | 'failed';
  modeApplied?: ProtectionMode;
  downgraded?: boolean;
  prUrl?: string;
  message: string;
}

export function resolveGithubToken(explicitToken?: string): string | null {
  if (explicitToken && explicitToken.trim()) return explicitToken.trim();
  if (process.env.GITHUB_TOKEN?.trim()) return process.env.GITHUB_TOKEN.trim();
  if (process.env.GH_TOKEN?.trim()) return process.env.GH_TOKEN.trim();

  try {
    const token = execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (token) return token;
  } catch {
    // gh CLI not installed or not logged in
  }

  return null;
}

async function githubRequest<T>(
  endpoint: string,
  token: string,
  init: RequestInit = {}
): Promise<T> {
  const url = endpoint.startsWith('https://')
    ? endpoint
    : `https://api.github.com${endpoint}`;

  const res = await fetch(url, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'no-anthropic-cli/1.1.0',
      ...(init.headers || {}),
    },
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(
      `GitHub API ${res.status} ${res.statusText} on ${endpoint}: ${body.slice(0, 240)}`
    );
  }

  return (await res.json()) as T;
}

export async function fetchOwnedRepositories(
  token: string,
  options: {
    org?: string;
    includeForks?: boolean;
    includePrivate?: boolean;
    filter?: string;
  } = {}
): Promise<GithubRepoSummary[]> {
  const results: GithubRepoSummary[] = [];
  let page = 1;

  while (page <= 5) {
    const basePath = options.org
      ? `/orgs/${encodeURIComponent(options.org)}/repos?type=all&sort=updated&per_page=100&page=${page}`
      : `/user/repos?affiliation=owner&sort=updated&per_page=100&page=${page}`;

    const rawList = await githubRequest<any[]>(basePath, token);
    if (!Array.isArray(rawList) || rawList.length === 0) break;

    for (const item of rawList) {
      if (item.archived || item.disabled) continue;
      if (!options.includeForks && item.fork) continue;
      if (options.includePrivate === false && item.private) continue;

      const summary: GithubRepoSummary = {
        fullName: item.full_name,
        name: item.name,
        owner: item.owner?.login || '',
        defaultBranch: item.default_branch || 'main',
        private: Boolean(item.private),
        fork: Boolean(item.fork),
        archived: Boolean(item.archived),
        stars: Number(item.stargazers_count || 0),
        spdxId: item.license?.spdx_id || null,
        cloneUrl: item.clone_url,
        htmlUrl: item.html_url,
      };

      if (options.filter) {
        const needle = options.filter.toLowerCase();
        if (!summary.fullName.toLowerCase().includes(needle)) continue;
      }

      results.push(summary);
    }

    if (rawList.length < 100) break;
    page++;
  }

  return results;
}

export async function fetchSpecificRepo(
  fullName: string,
  token: string
): Promise<GithubRepoSummary> {
  const item = await githubRequest<any>(`/repos/${fullName}`, token);
  return {
    fullName: item.full_name,
    name: item.name,
    owner: item.owner?.login || fullName.split('/')[0],
    defaultBranch: item.default_branch || 'main',
    private: Boolean(item.private),
    fork: Boolean(item.fork),
    archived: Boolean(item.archived),
    stars: Number(item.stargazers_count || 0),
    spdxId: item.license?.spdx_id || null,
    cloneUrl: item.clone_url,
    htmlUrl: item.html_url,
  };
}

function gitWithToken(
  cwd: string,
  token: string,
  args: string[]
): string {
  // Pass token via HTTP Basic header so it is NEVER written to .git/config or process error URLs
  const basic = Buffer.from(`x-access-token:${token}`, 'utf8').toString(
    'base64'
  );
  return execFileSync(
    'git',
    [
      '-c',
      `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`,
      ...args,
    ],
    {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  ).trim();
}

export function buildBatchPrBody(params: {
  modeRequested: ProtectionMode;
  modeApplied: ProtectionMode;
  downgraded: boolean;
  downgradeReason?: string;
  changedFiles: { relativePath: string; action: string; summary: string }[];
}): string {
  const lines: string[] = [];
  lines.push('## No-Claude Repository Shield');
  lines.push('');

  if (params.modeApplied === 'strict') {
    lines.push(
      'This PR adopts the **MIT + NO CLAUDE License (`MITNC-1.0`)** alongside technical safeguards blocking Anthropic crawlers and Claude Code agents.'
    );
  } else {
    lines.push(
      'This PR adds **Open-Source Safe (`soft` mode)** technical safeguards blocking Anthropic crawlers, training scrapers, and Claude Code agents **without altering the repository\'s existing open-source license**.'
    );
  }

  if (params.downgraded && params.downgradeReason) {
    lines.push('');
    lines.push(
      `> **Automated Legal Safety Guard:** Requested \`strict\` (\`MITNC-1.0\`) mode was automatically downgraded to \`soft\` mode for this repository because: **${params.downgradeReason}**. Existing license terms remain untouched.`
    );
  }

  lines.push('');
  lines.push('### Changes Applied');
  lines.push('');
  for (const ch of params.changedFiles) {
    if (ch.action === 'unchanged') continue;
    lines.push(`- **\`${ch.relativePath}\`** (${ch.action}): ${ch.summary}`);
  }

  lines.push('');
  lines.push('### Technical & Legal Scope');
  lines.push(
    '- **Web & Docs Crawlers:** Blocks `ClaudeBot`, `Claude-SearchBot`, `Claude-User`, `Claude-Web`, and `anthropic-ai` via `robots.txt` and EU Directive 2019/790 TDM reservation (`tdmrep.json`).'
  );
  lines.push(
    '- **Claude Code Guardrails:** Configures `.claude/settings.json` (`permissions.deny` + `exit 2` hooks), `.claudeignore`, and `CLAUDE.md` policy notice.'
  );
  if (params.modeApplied === 'strict') {
    lines.push(
      '- **License Note:** `MITNC-1.0` (`LicenseRef-MITNC-1.0`) is a Source-Available license granting MIT terms to everyone except Anthropic, PBC and its affiliates. Note that entity-specific exclusions are not OSI-approved and are incompatible with GPL.'
    );
  }

  lines.push('');
  lines.push('---');
  lines.push(
    '*Generated via [`npx no-anthropic batch`](https://github.com/no-claude/guard)*'
  );
  return lines.join('\n');
}

/**
 * Idempotently opens a new PR or updates an existing open PR for the same head branch.
 */
export async function upsertBatchPullRequest(params: {
  fullName: string;
  owner: string;
  branchName: string;
  baseBranch: string;
  title: string;
  body: string;
  token: string;
  fetcher?: typeof githubRequest;
}): Promise<{ updated: boolean; htmlUrl: string; number: number }> {
  const req = params.fetcher || githubRequest;
  const headQuery = encodeURIComponent(`${params.owner}:${params.branchName}`);
  const existing = await req<any[]>(
    `/repos/${params.fullName}/pulls?state=open&head=${headQuery}`,
    params.token
  );

  if (Array.isArray(existing) && existing.length > 0) {
    const pr = existing[0];
    const patched = await req<any>(
      `/repos/${params.fullName}/pulls/${pr.number}`,
      params.token,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: params.title,
          body: params.body,
        }),
      }
    );
    return {
      updated: true,
      htmlUrl: patched.html_url || pr.html_url,
      number: pr.number,
    };
  }

  const created = await req<any>(`/repos/${params.fullName}/pulls`, params.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: params.title,
      head: params.branchName,
      base: params.baseBranch,
      body: params.body,
    }),
  });

  return {
    updated: false,
    htmlUrl: created.html_url,
    number: created.number,
  };
}

export async function processSingleRepoBatch(
  repo: GithubRepoSummary,
  token: string,
  options: BatchOptions
): Promise<BatchRepoOutcome> {
  const tmpBase = fs.mkdtempSync(
    path.join(os.tmpdir(), `no-claude-${repo.name}-`)
  );
  const branchName = options.branchName || 'chore/no-claude-shield';

  try {
    // Blobless clone is ultra-fast AND preserves complete commit history for accurate contributor audit!
    gitWithToken(tmpBase, token, [
      'clone',
      '--filter=blob:none',
      '--branch',
      repo.defaultBranch,
      repo.cloneUrl,
      'repo',
    ]);

    const workDir = path.join(tmpBase, 'repo');

    const result = applyShield({
      rootDir: workDir,
      mode: options.mode,
      author: options.author,
      year: options.year,
      crawlerScope: options.crawlerScope || 'all',
      ciGuard: options.ciGuard ?? 'block',
      edgeSnippets: Boolean(options.edgeSnippets),
      readmeBadge: options.readmeBadge !== false,
      forceRelicense: Boolean(options.forceRelicense),
      autoDowngradeOnRisk: !options.forceRelicense,
      dryRun: Boolean(options.dryRun),
    });

    const activeChanges = result.changes.filter((c) => c.action !== 'unchanged');
    if (activeChanges.length === 0) {
      return {
        repo: repo.fullName,
        status: 'skipped',
        modeApplied: result.modeApplied,
        message: 'Already protected (no file changes needed)',
      };
    }

    if (options.dryRun) {
      return {
        repo: repo.fullName,
        status: 'dry-run',
        modeApplied: result.modeApplied,
        downgraded: result.downgradedFromStrict,
        message: `Would update ${activeChanges.length} file(s) [${result.modeApplied} mode${
          result.downgradedFromStrict ? ' - auto-downgraded for safety' : ''
        }]`,
      };
    }

    execFileSync('git', ['checkout', '-B', branchName], {
      cwd: workDir,
      stdio: 'ignore',
    });

    try {
      execFileSync('git', ['config', 'user.name'], {
        cwd: workDir,
        stdio: 'ignore',
      });
    } catch {
      execFileSync('git', ['config', 'user.name', 'no-claude-bot'], {
        cwd: workDir,
        stdio: 'ignore',
      });
      execFileSync(
        'git',
        ['config', 'user.email', 'no-claude-bot@users.noreply.github.com'],
        { cwd: workDir, stdio: 'ignore' }
      );
    }

    execFileSync('git', ['add', '-A'], { cwd: workDir, stdio: 'ignore' });
    const commitTitle =
      result.modeApplied === 'strict'
        ? 'chore: adopt MITNC-1.0 license and no-claude shield'
        : 'chore: add no-claude crawler and agent shield';
    execFileSync('git', ['commit', '-m', commitTitle], {
      cwd: workDir,
      stdio: 'ignore',
    });

    gitWithToken(workDir, token, [
      'push',
      '--force',
      'origin',
      branchName,
    ]);

    const prBody = buildBatchPrBody({
      modeRequested: options.mode,
      modeApplied: result.modeApplied,
      downgraded: result.downgradedFromStrict,
      downgradeReason: result.downgradeReason,
      changedFiles: activeChanges,
    });

    const prResult = await upsertBatchPullRequest({
      fullName: repo.fullName,
      owner: repo.owner,
      branchName,
      baseBranch: repo.defaultBranch,
      title: commitTitle,
      body: prBody,
      token,
    });

    return {
      repo: repo.fullName,
      status: prResult.updated ? 'pr-updated' : 'pr-created',
      modeApplied: result.modeApplied,
      downgraded: result.downgradedFromStrict,
      prUrl: prResult.htmlUrl,
      message: prResult.updated
        ? `Existing PR updated: ${prResult.htmlUrl}`
        : `PR opened: ${prResult.htmlUrl}`,
    };
  } catch (err: any) {
    return {
      repo: repo.fullName,
      status: 'failed',
      message: err?.message || String(err),
    };
  } finally {
    try {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}
