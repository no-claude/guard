import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  RelicenseSafetyError,
  applyShield,
  auditRepository,
  checkPr,
  formatIpBlockRules,
  handleMcpMessage,
  isShieldEnabled,
  parseAnthropicIpFeed,
  revertShield,
  switchShield,
  upsertBatchPullRequest,
} from '../index.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `no-claude-test-${prefix}-`));
}

function initGitRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Alice'], {
    cwd: dir,
    stdio: 'ignore',
  });
  execFileSync('git', ['config', 'user.email', 'alice@example.com'], {
    cwd: dir,
    stdio: 'ignore',
  });
}

function commitAll(
  dir: string,
  message: string,
  authorName = 'Alice',
  authorEmail = 'alice@example.com'
): void {
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync(
    'git',
    [
      '-c',
      `user.name=${authorName}`,
      '-c',
      `user.email=${authorEmail}`,
      'commit',
      '-m',
      message,
      '--allow-empty',
    ],
    {
      cwd: dir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: authorName,
        GIT_AUTHOR_EMAIL: authorEmail,
        GIT_COMMITTER_NAME: authorName,
        GIT_COMMITTER_EMAIL: authorEmail,
      },
      stdio: 'ignore',
    }
  );
}

const SAMPLE_MIT = `MIT License

Copyright (c) 2024-2026 Alice Dev

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction.
`;

const SAMPLE_GPL3 = `GNU GENERAL PUBLIC LICENSE
Version 3, 29 June 2007

Copyright (C) 2007 Free Software Foundation, Inc.
Everyone is permitted to copy and distribute verbatim copies of this license document.
`;

test('Soft mode preserves existing OSI license while applying full technical & crawler blocks', (t) => {
  const dir = makeTempDir('soft');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'LICENSE'), SAMPLE_MIT, 'utf8');
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'demo-app', version: '1.0.0', license: 'MIT' }, null, 2) + '\n',
    'utf8'
  );
  fs.writeFileSync(path.join(dir, 'next.config.mjs'), 'export default {};\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'README.md'), '# Demo App\n\nHello world.\n', 'utf8');

  const res = applyShield({
    rootDir: dir,
    mode: 'soft',
    edgeSnippets: true,
    contributing: true,
    llmsTxt: true,
    ciGuard: 'block',
  });

  assert.equal(res.modeApplied, 'soft');
  assert.equal(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'), SAMPLE_MIT);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).license,
    'MIT'
  );

  // Next.js detected -> public/robots.txt, public/.well-known/tdmrep.json, public/llms.txt
  const robots = fs.readFileSync(path.join(dir, 'public/robots.txt'), 'utf8');
  assert.match(robots, /User-agent: ClaudeBot\s+Disallow: \//);
  assert.match(robots, /User-agent: Claude-SearchBot\s+Disallow: \//);
  assert.match(robots, /User-agent: Claude-User\s+Disallow: \//);

  const tdm = JSON.parse(
    fs.readFileSync(path.join(dir, 'public/.well-known/tdmrep.json'), 'utf8')
  );
  assert.equal(tdm[0]['tdm-reservation'], 1);

  const llms = fs.readFileSync(path.join(dir, 'public/llms.txt'), 'utf8');
  assert.match(llms, /Anthropic \/ Claude Usage Restriction/);

  const contrib = fs.readFileSync(path.join(dir, 'CONTRIBUTING.md'), 'utf8');
  assert.match(contrib, /Co-Authored-By: Claude/);

  const claudeIgnore = fs.readFileSync(path.join(dir, '.claudeignore'), 'utf8');
  assert.match(claudeIgnore, /^\*$/m);
  assert.match(claudeIgnore, /^!CLAUDE\.md$/m);

  // Claude Code settings.json: valid permissions.deny (no Write(...) warning!) + cross-platform exit 2 hook
  const claudeSettings = JSON.parse(
    fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8')
  );
  assert.ok(claudeSettings.permissions.deny.includes('Read(**)'));
  assert.ok(claudeSettings.permissions.deny.includes('Edit(**)'));
  assert.ok(claudeSettings.permissions.deny.includes('Bash'));
  assert.ok(
    !claudeSettings.permissions.deny.some((r: string) => r.startsWith('Write(')),
    'Must not emit unsupported Write(...) permission rule'
  );

  // Execute generated hook command in system shell to verify exit code 2 + stderr output
  const hookCmd = claudeSettings.hooks.UserPromptSubmit[0].hooks[0].command;
  const hookRun =
    process.platform === 'win32'
      ? spawnSync('cmd.exe', ['/d', '/s', '/c', hookCmd], { encoding: 'utf8' })
      : spawnSync('/bin/sh', ['-c', hookCmd], { encoding: 'utf8' });
  assert.equal(hookRun.status, 2);
  assert.match(hookRun.stderr, /\[no-claude\] Access denied/);

  // Idempotency check: second run reports all files unchanged
  const secondRun = applyShield({
    rootDir: dir,
    mode: 'soft',
    edgeSnippets: true,
    contributing: true,
    llmsTxt: true,
    ciGuard: 'block',
  });
  assert.ok(
    secondRun.changes.every((c) => c.action === 'unchanged'),
    'Re-running applyShield must be 100% idempotent'
  );
});

test('Strict mode handles Monorepo workspaces (npm/pnpm + Cargo workspace) and Hugging Face YAML frontmatter', (t) => {
  const dir = makeTempDir('strict-monorepo-hf');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  initGitRepo(dir);
  fs.writeFileSync(path.join(dir, 'LICENSE'), SAMPLE_MIT, 'utf8');

  // Node + pnpm monorepo
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify(
      { name: 'mono-root', license: 'MIT', workspaces: ['packages/*'] },
      null,
      2
    ) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    `packages:\n  - "apps/*"\n`,
    'utf8'
  );
  fs.mkdirSync(path.join(dir, 'packages/core'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'apps/web'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'packages/core/package.json'),
    JSON.stringify({ name: '@mono/core', license: 'MIT' }, null, 2) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'apps/web/package.json'),
    JSON.stringify({ name: '@mono/web', license: 'MIT' }, null, 2) + '\n',
    'utf8'
  );

  // Rust Cargo Workspace
  fs.writeFileSync(
    path.join(dir, 'Cargo.toml'),
    `[workspace]\nmembers = ["crates/*"]\n\n[workspace.package]\nversion = "0.1.0"\nlicense = "MIT"\n`,
    'utf8'
  );
  fs.mkdirSync(path.join(dir, 'crates/engine'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'crates/engine/Cargo.toml'),
    `[package]\nname = "engine"\nversion.workspace = true\nlicense.workspace = true\n\n[dependencies]\nserde = "1.0"\n`,
    'utf8'
  );

  // Python PEP 639
  fs.writeFileSync(
    path.join(dir, 'pyproject.toml'),
    `[project]\nname = "polyglot"\nversion = "0.1.0"\n\n[project.license]\ntext = "MIT"\n`,
    'utf8'
  );

  // Hugging Face Model Card README with YAML frontmatter
  fs.writeFileSync(
    path.join(dir, 'README.md'),
    `---\nlicense: mit\npipeline_tag: text-generation\ntags:\n  - llm\n---\n\n# Open LLM Model\n\nWeights & code.\n`,
    'utf8'
  );

  commitAll(dir, 'Initial commit', 'Alice Dev', 'alice@example.com');
  commitAll(
    dir,
    'Web UI edit by same author',
    'Alice Dev',
    '99999+alicedev@users.noreply.github.com'
  );
  commitAll(
    dir,
    'chore(deps): bump serde',
    'dependabot[bot]',
    '49699333+dependabot[bot]@users.noreply.github.com'
  );

  const preAudit = auditRepository(dir);
  assert.equal(preAudit.contributors.length, 1);
  assert.ok(preAudit.ecosystems.includes('huggingface'));

  const res = applyShield({
    rootDir: dir,
    mode: 'strict',
  });
  assert.equal(res.modeApplied, 'strict');

  // Verify npm & pnpm workspace packages updated
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, 'packages/core/package.json'), 'utf8')).license,
    'SEE LICENSE IN LICENSE'
  );
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, 'apps/web/package.json'), 'utf8')).license,
    'SEE LICENSE IN LICENSE'
  );

  // Verify Cargo root [workspace.package] AND member crate license-file.workspace = true
  const rootCargo = fs.readFileSync(path.join(dir, 'Cargo.toml'), 'utf8');
  assert.match(rootCargo, /license-file = "LICENSE"/);
  assert.doesNotMatch(rootCargo, /^\s*license\s*=/m);

  const memberCargo = fs.readFileSync(path.join(dir, 'crates/engine/Cargo.toml'), 'utf8');
  assert.match(memberCargo, /license-file\.workspace = true/);
  assert.doesNotMatch(memberCargo, /^\s*license\.workspace\s*=/m);

  // Verify Hugging Face frontmatter intact at top of README.md AND badge inserted AFTER ---
  const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  assert.ok(readme.startsWith('---\n'), 'YAML frontmatter must remain at line 1');
  const fmEndIdx = readme.indexOf('\n---', 4);
  const fmBlock = readme.slice(0, fmEndIdx);
  const bodyBlock = readme.slice(fmEndIdx);
  assert.match(fmBlock, /^license: other$/m);
  assert.match(fmBlock, /^license_name: mitnc-1\.0$/m);
  assert.match(fmBlock, /^license_link: LICENSE$/m);
  assert.doesNotMatch(fmBlock, /no-claude-badge/);
  assert.match(bodyBlock, /License-MITNC--1\.0/);
});

test('Multi-contributor and GPL safety checks block accidental strict relicensing and auto-downgrade in batch mode', (t) => {
  const multiDir = makeTempDir('multi-contrib');
  t.after(() => fs.rmSync(multiDir, { recursive: true, force: true }));

  initGitRepo(multiDir);
  fs.writeFileSync(path.join(multiDir, 'LICENSE'), SAMPLE_MIT, 'utf8');
  commitAll(multiDir, 'feat: core', 'Alice', 'alice@example.com');
  commitAll(multiDir, 'fix: edge case PR', 'Bob External', 'bob@external.org');

  assert.throws(
    () =>
      applyShield({
        rootDir: multiDir,
        mode: 'strict',
      }),
    (err: unknown) => {
      assert.ok(err instanceof RelicenseSafetyError);
      assert.match(err.message, /2 Human Contributors Detected/);
      return true;
    }
  );

  const batchRes = applyShield({
    rootDir: multiDir,
    mode: 'strict',
    autoDowngradeOnRisk: true,
  });
  assert.equal(batchRes.modeApplied, 'soft');
  assert.equal(batchRes.downgradedFromStrict, true);
  assert.equal(fs.readFileSync(path.join(multiDir, 'LICENSE'), 'utf8'), SAMPLE_MIT);

  const gplDir = makeTempDir('gpl-repo');
  t.after(() => fs.rmSync(gplDir, { recursive: true, force: true }));

  initGitRepo(gplDir);
  fs.writeFileSync(path.join(gplDir, 'LICENSE'), SAMPLE_GPL3, 'utf8');
  commitAll(gplDir, 'Initial GPL release', 'Alice', 'alice@example.com');

  assert.throws(
    () =>
      applyShield({
        rootDir: gplDir,
        mode: 'strict',
      }),
    (err: unknown) => {
      assert.ok(err instanceof RelicenseSafetyError);
      assert.match(err.message, /GPL-3\.0 License is Incompatible/);
      return true;
    }
  );
});

test('revertShield cleanly strips all managed sections while preserving existing user configs', (t) => {
  const dir = makeTempDir('revert');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.claude/settings.json'),
    JSON.stringify({ permissions: { allow: ['Bash(npm test)'] } }, null, 2) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'CLAUDE.md'),
    '# Existing Team Notes\n\nKeep these notes.\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'CONTRIBUTING.md'),
    '# How to Contribute\n\nRun tests first.\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'robots.txt'),
    'User-agent: *\nAllow: /\nSitemap: https://example.com/sitemap.xml\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'README.md'),
    '# Existing Repo\n\n[![CI](https://example.com/ci.svg)](https://example.com)\n',
    'utf8'
  );

  applyShield({
    rootDir: dir,
    mode: 'soft',
    crawlerScope: 'training-only',
    edgeSnippets: true,
    llmsTxt: true,
  });

  const robotsDuring = fs.readFileSync(path.join(dir, 'robots.txt'), 'utf8');
  assert.match(robotsDuring, /User-agent: ClaudeBot\s+Disallow: \//);
  assert.match(robotsDuring, /User-agent: Claude-SearchBot\s+Allow: \//);

  revertShield(dir);

  const settingsAfter = JSON.parse(
    fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8')
  );
  assert.deepEqual(settingsAfter, { permissions: { allow: ['Bash(npm test)'] } });
  assert.equal(
    fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'),
    '# Existing Team Notes\n\nKeep these notes.\n'
  );
  assert.equal(
    fs.readFileSync(path.join(dir, 'CONTRIBUTING.md'), 'utf8'),
    '# How to Contribute\n\nRun tests first.\n'
  );
  assert.ok(!fs.existsSync(path.join(dir, '.claudeignore')));
  assert.ok(!fs.existsSync(path.join(dir, 'llms.txt')));
  assert.ok(!fs.existsSync(path.join(dir, '.github/workflows/no-claude.yml')));
});

test('checkPr honors .no-clauderc.json custom patterns & MCP blocking, and CLI runs end-to-end', (t) => {
  const dir = makeTempDir('check-pr');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  initGitRepo(dir);
  fs.writeFileSync(
    path.join(dir, '.no-clauderc.json'),
    JSON.stringify({ extraPatterns: ['Claude-Opus-Helper'], blockMcpConfig: true }),
    'utf8'
  );
  fs.writeFileSync(path.join(dir, 'index.js'), 'console.log(1);\n', 'utf8');
  commitAll(dir, 'feat: clean human commit');

  assert.equal(checkPr({ rootDir: dir }).passed, true);

  fs.writeFileSync(path.join(dir, '.mcp.json'), '{}', 'utf8');
  commitAll(dir, 'feat: assisted by Claude-Opus-Helper');

  const dirty = checkPr({ rootDir: dir });
  assert.equal(dirty.passed, false);
  assert.equal(dirty.commitIssues.length, 1);
  assert.equal(dirty.fileIssues.length, 1);

  const cliPath = path.resolve('dist/cli.js');
  const cliCheck = spawnSync(
    process.execPath,
    [cliPath, 'check-pr', '--dir', dir, '--json'],
    { encoding: 'utf8' }
  );
  assert.equal(cliCheck.status, 1);
  assert.equal(JSON.parse(cliCheck.stdout).passed, false);

  const cliApply = spawnSync(
    process.execPath,
    [cliPath, '--dir', dir, '--mode', 'soft', '-y'],
    { encoding: 'utf8' }
  );
  assert.equal(cliApply.status, 0);
  assert.match(cliApply.stdout, /SHIELD APPLIED/);
});

test('Anthropic IP feed parser & multi-format generator (nginx, cloudflare, caddy, apache, iptables)', () => {
  const feed = parseAnthropicIpFeed({
    creationTime: '2026-12-19T23:26:35Z',
    prefixes: [
      { ipv4Prefix: '216.73.216.0/22' },
      { ipv4Prefix: '34.162.230.222/32' },
      { ipv6Prefix: '2600:1901::/32' },
    ],
  });

  assert.equal(feed.ipv4.length, 2);
  assert.equal(feed.ipv6.length, 1);

  assert.match(formatIpBlockRules(feed, 'nginx'), /geo \$block_anthropic_ip[\s\S]*216\.73\.216\.0\/22 1;/);
  assert.match(formatIpBlockRules(feed, 'cloudflare'), /ip\.src in \{216\.73\.216\.0\/22 34\.162\.230\.222\/32 2600:1901::\/32\}/);
  assert.match(formatIpBlockRules(feed, 'caddy'), /remote_ip 216\.73\.216\.0\/22/);
  assert.match(formatIpBlockRules(feed, 'apache'), /Require not ip 216\.73\.216\.0\/22/);
  const ipt = formatIpBlockRules(feed, 'iptables');
  assert.match(ipt, /iptables -I INPUT -s 216\.73\.216\.0\/22/);
  assert.match(ipt, /ip6tables -I INPUT -s 2600:1901::\/32/);
});

test('upsertBatchPullRequest updates existing open PR idempotently instead of failing with 422', async () => {
  const calls: { endpoint: string; method: string }[] = [];
  const fakeFetch = async <T>(
    endpoint: string,
    _token: string,
    init: RequestInit = {}
  ): Promise<T> => {
    const method = init.method || 'GET';
    calls.push({ endpoint, method });
    if (method === 'GET') {
      return [
        { number: 42, html_url: 'https://github.com/org/repo/pull/42' },
      ] as unknown as T;
    }
    return {
      number: 42,
      html_url: 'https://github.com/org/repo/pull/42',
    } as unknown as T;
  };

  const res = await upsertBatchPullRequest({
    fullName: 'org/repo',
    owner: 'org',
    branchName: 'chore/no-claude-shield',
    baseBranch: 'main',
    title: 'chore: add no-claude shield',
    body: 'Updated body',
    token: 'test-token',
    fetcher: fakeFetch,
  });

  assert.equal(res.updated, true);
  assert.equal(res.number, 42);
  assert.equal(calls[0].method, 'GET');
  assert.equal(calls[1].method, 'PATCH');
  assert.equal(calls[1].endpoint, '/repos/org/repo/pulls/42');
});

test('One-click on / off / toggle remembers options and losslessly restores original LICENSE & manifests', (t) => {
  const dir = makeTempDir('toggle-switch');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const origPkg =
    JSON.stringify({ name: 'toggle-demo', version: '1.0.0', license: 'MIT' }, null, 2) + '\n';
  const origCargo = `[package]\nname = "toggle-demo"\nversion = "0.1.0"\nlicense = "MIT"\n`;
  const origReadme = `---\nlicense: mit\npipeline_tag: text-generation\n---\n\n# Toggle Demo\n`;

  fs.writeFileSync(path.join(dir, 'LICENSE'), SAMPLE_MIT, 'utf8');
  fs.writeFileSync(path.join(dir, 'package.json'), origPkg, 'utf8');
  fs.writeFileSync(path.join(dir, 'Cargo.toml'), origCargo, 'utf8');
  fs.writeFileSync(path.join(dir, 'README.md'), origReadme, 'utf8');

  assert.equal(isShieldEnabled(dir), false);

  // 1. Turn ON in strict mode with edge snippets
  const onRes = switchShield(dir, 'on', {
    mode: 'strict',
    author: 'Alice Dev',
    edgeSnippets: true,
  });
  assert.equal(onRes.action, 'turned-on');
  assert.equal(onRes.modeApplied, 'strict');
  assert.equal(isShieldEnabled(dir), true);
  assert.match(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'), /MITNC-1\.0/);
  assert.ok(fs.existsSync(path.join(dir, '.no-claude/edge-blocking-rules.md')));

  // 2. Toggle -> turns OFF and restores original MIT LICENSE, package.json, Cargo.toml, & HF README byte-for-byte!
  const offRes = switchShield(dir, 'toggle');
  assert.equal(offRes.action, 'turned-off');
  assert.equal(offRes.restoredLicense, true);
  assert.equal(isShieldEnabled(dir), false);
  assert.equal(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'), SAMPLE_MIT);
  assert.equal(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'), origPkg);
  assert.equal(fs.readFileSync(path.join(dir, 'Cargo.toml'), 'utf8'), origCargo);
  assert.equal(fs.readFileSync(path.join(dir, 'README.md'), 'utf8'), origReadme);
  assert.ok(!fs.existsSync(path.join(dir, '.claude/settings.json')));
  assert.ok(!fs.existsSync(path.join(dir, '.claudeignore')));

  // 3. Toggle again with ZERO flags -> remembers strict mode + Alice Dev + edgeSnippets!
  const reOnRes = switchShield(dir, 'toggle');
  assert.equal(reOnRes.action, 'turned-on');
  assert.equal(reOnRes.modeApplied, 'strict');
  assert.equal(isShieldEnabled(dir), true);
  assert.match(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'), /MITNC-1\.0/);
  assert.ok(fs.existsSync(path.join(dir, '.no-claude/edge-blocking-rules.md')));

  // 4. Turn OFF with --purge -> restores originals AND removes .no-claude/state.json completely
  const purgeRes = switchShield(dir, 'off', { purgeState: true });
  assert.equal(purgeRes.restoredLicense, true);
  assert.equal(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'), SAMPLE_MIT);
  assert.ok(!fs.existsSync(path.join(dir, '.no-claude/state.json')));
});

test('Zero-dependency MCP server handles initialize, tools/list, tools/call and stdio framing cleanly', async (t) => {
  const dir = makeTempDir('mcp-server');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'LICENSE'), SAMPLE_MIT, 'utf8');
  fs.writeFileSync(path.join(dir, 'README.md'), '# MCP Repo\n', 'utf8');

  const initResp = await handleMcpMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26' },
  });
  assert.equal((initResp?.result as any)?.serverInfo?.name, 'no-claude');

  const listResp = await handleMcpMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
  });
  const toolNames = ((listResp?.result as any)?.tools || []).map((x: any) => x.name);
  assert.ok(toolNames.includes('no_claude_toggle'));
  assert.ok(toolNames.includes('no_claude_audit'));
  assert.ok(toolNames.includes('no_claude_sync_ips'));

  // Toggle ON via MCP tool call
  const callOn = await handleMcpMessage({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: {
      name: 'no_claude_toggle',
      arguments: { dir, action: 'on', mode: 'soft' },
    },
  });
  assert.equal((callOn?.result as any)?.isError, false);
  const parsedOn = JSON.parse((callOn?.result as any).content[0].text);
  assert.equal(parsedOn.enabled, true);
  assert.ok(fs.existsSync(path.join(dir, '.claude/settings.json')));

  // Real stdio subprocess verification (ensure stdout emits ONLY valid JSON-RPC frames, zero banners)
  const cliPath = path.resolve('dist/cli.js');
  const stdioInput =
    JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'initialize' }) +
    '\n' +
    JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/list' }) +
    '\n';
  const proc = spawnSync(process.execPath, [cliPath, 'mcp'], {
    input: stdioInput,
    encoding: 'utf8',
  });
  assert.equal(proc.status, 0);
  const outLines = proc.stdout.trim().split(/\r?\n/);
  assert.equal(outLines.length, 2);
  assert.equal(JSON.parse(outLines[0]).id, 10);
  assert.equal(JSON.parse(outLines[1]).result.tools.length, 6);
});
