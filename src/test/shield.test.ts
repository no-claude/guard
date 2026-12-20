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
  revertShield,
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
    ciGuard: 'block',
  });

  assert.equal(res.modeApplied, 'soft');
  assert.equal(fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8'), SAMPLE_MIT);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).license,
    'MIT'
  );

  // Next.js detected -> public/robots.txt & public/.well-known/tdmrep.json
  const robots = fs.readFileSync(path.join(dir, 'public/robots.txt'), 'utf8');
  assert.match(robots, /User-agent: ClaudeBot\s+Disallow: \//);
  assert.match(robots, /User-agent: Claude-SearchBot\s+Disallow: \//);
  assert.match(robots, /User-agent: Claude-User\s+Disallow: \//);

  const tdm = JSON.parse(
    fs.readFileSync(path.join(dir, 'public/.well-known/tdmrep.json'), 'utf8')
  );
  assert.equal(tdm[0]['tdm-reservation'], 1);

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

  // Actually execute the hook command in system shell to verify exit code 2 + stderr output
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
    ciGuard: 'block',
  });
  assert.ok(
    secondRun.changes.every((c) => c.action === 'unchanged'),
    'Re-running applyShield must be 100% idempotent'
  );
});

test('Strict mode rewrites LICENSE and package.json / Cargo.toml / pyproject.toml for sole author (with bot & GitHub noreply deduplication)', (t) => {
  const dir = makeTempDir('strict-polyglot');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  initGitRepo(dir);
  fs.writeFileSync(path.join(dir, 'LICENSE'), SAMPLE_MIT, 'utf8');
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'polyglot', license: 'MIT' }, null, 2) + '\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'Cargo.toml'),
    `[package]\nname = "polyglot"\nversion = "0.1.0"\nlicense = "MIT"\n\n[dependencies]\nserde = "1.0"\n`,
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'pyproject.toml'),
    `[project]\nname = "polyglot"\nversion = "0.1.0"\n\n[project.license]\ntext = "MIT"\n`,
    'utf8'
  );
  fs.writeFileSync(path.join(dir, 'README.md'), '# Polyglot Project\n', 'utf8');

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
  assert.equal(
    preAudit.contributors.length,
    1,
    'Must merge same author noreply email and ignore dependabot[bot]'
  );
  assert.equal(preAudit.hasMultipleHumanContributors, false);

  const res = applyShield({
    rootDir: dir,
    mode: 'strict',
  });

  assert.equal(res.modeApplied, 'strict');

  const lic = fs.readFileSync(path.join(dir, 'LICENSE'), 'utf8');
  assert.match(lic, /MIT \+ NO CLAUDE License \(MITNC-1\.0\)/);
  assert.match(lic, /SPDX-License-Identifier: LicenseRef-MITNC-1\.0/);
  assert.match(lic, /Copyright \(c\) 2024-2026 Alice Dev/);

  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.equal(pkg.license, 'SEE LICENSE IN LICENSE');

  const cargo = fs.readFileSync(path.join(dir, 'Cargo.toml'), 'utf8');
  assert.match(cargo, /license-file = "LICENSE"/);
  assert.doesNotMatch(cargo, /^\s*license\s*=/m);
  assert.match(cargo, /serde = "1\.0"/);

  const py = fs.readFileSync(path.join(dir, 'pyproject.toml'), 'utf8');
  assert.match(py, /license = "LicenseRef-MITNC-1\.0"/);
  assert.match(py, /license-files = \["LICENSE"\]/);
  assert.doesNotMatch(py, /\[project\.license\]/);

  const readme = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  assert.match(readme, /License-MITNC--1\.0/);
});

test('Multi-contributor and GPL safety checks block accidental strict relicensing and auto-downgrade in batch mode', (t) => {
  // 1. Multi-contributor repo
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

  // Batch mode auto-downgrade keeps original MIT license intact while applying Soft Shield
  const batchRes = applyShield({
    rootDir: multiDir,
    mode: 'strict',
    autoDowngradeOnRisk: true,
  });
  assert.equal(batchRes.modeApplied, 'soft');
  assert.equal(batchRes.downgradedFromStrict, true);
  assert.equal(fs.readFileSync(path.join(multiDir, 'LICENSE'), 'utf8'), SAMPLE_MIT);
  assert.ok(fs.existsSync(path.join(multiDir, '.claude/settings.json')));

  // 2. GPL-3.0 sole-author repo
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

test('revertShield cleanly strips managed sections while preserving existing user configs', (t) => {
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
  });

  // Verify training-only scope wrote Allow for SearchBot and Disallow for ClaudeBot
  const robotsDuring = fs.readFileSync(path.join(dir, 'robots.txt'), 'utf8');
  assert.match(robotsDuring, /User-agent: ClaudeBot\s+Disallow: \//);
  assert.match(robotsDuring, /User-agent: Claude-SearchBot\s+Allow: \//);
  assert.match(robotsDuring, /Sitemap: https:\/\/example\.com\/sitemap\.xml/);

  revertShield(dir);

  const settingsAfter = JSON.parse(
    fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8')
  );
  assert.deepEqual(settingsAfter, { permissions: { allow: ['Bash(npm test)'] } });

  const claudeMdAfter = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8');
  assert.equal(claudeMdAfter, '# Existing Team Notes\n\nKeep these notes.\n');

  const robotsAfter = fs.readFileSync(path.join(dir, 'robots.txt'), 'utf8');
  assert.doesNotMatch(robotsAfter, /ClaudeBot/);
  assert.match(robotsAfter, /Sitemap: https:\/\/example\.com\/sitemap\.xml/);

  const readmeAfter = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
  assert.doesNotMatch(readmeAfter, /no-claude-badge/);
  assert.match(readmeAfter, /Existing Repo/);
  assert.ok(!fs.existsSync(path.join(dir, '.github/workflows/no-claude.yml')));
  assert.ok(!fs.existsSync(path.join(dir, '.no-claude/edge-blocking-rules.md')));
});

test('checkPr detects Claude Co-Authored-By trailers and CLI runs end-to-end', (t) => {
  const dir = makeTempDir('check-pr');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  initGitRepo(dir);
  fs.writeFileSync(path.join(dir, 'index.js'), 'console.log(1);\n', 'utf8');
  commitAll(dir, 'feat: clean human commit');

  const cleanCheck = checkPr({ rootDir: dir });
  assert.equal(cleanCheck.passed, true);

  commitAll(
    dir,
    'feat: sneaky commit\n\nCo-Authored-By: Claude <noreply@anthropic.com>'
  );

  const dirtyCheck = checkPr({ rootDir: dir });
  assert.equal(dirtyCheck.passed, false);
  assert.equal(dirtyCheck.commitIssues.length, 1);

  // CLI subprocess test
  const cliPath = path.resolve('dist/cli.js');
  const cliCheck = spawnSync(
    process.execPath,
    [cliPath, 'check-pr', '--dir', dir, '--json'],
    { encoding: 'utf8' }
  );
  assert.equal(cliCheck.status, 1);
  const parsed = JSON.parse(cliCheck.stdout);
  assert.equal(parsed.passed, false);

  const cliApply = spawnSync(
    process.execPath,
    [cliPath, '--dir', dir, '--mode', 'soft', '-y'],
    { encoding: 'utf8' }
  );
  assert.equal(cliApply.status, 0);
  assert.match(cliApply.stdout, /SHIELD APPLIED/);
});
