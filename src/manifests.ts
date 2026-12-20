import fs from 'node:fs';
import path from 'node:path';
import { FileChange } from './types.js';
import { isHuggingFaceCardReadme } from './audit.js';

function detectIndent(rawJson: string): string | number {
  const match = rawJson.match(/^[ \t]+(?=")/m);
  if (!match) return 2;
  return match[0].includes('\t') ? '\t' : match[0].length;
}

/**
 * Expands simple workspace patterns (e.g. `packages/*`, `crates/*`, `apps/web`)
 * into existing directories without external glob dependencies.
 */
function expandWorkspaceDirPatterns(
  rootDir: string,
  patterns: string[]
): string[] {
  const dirs: string[] = [];
  const ignored = new Set(['node_modules', '.git', 'dist', 'target', 'build']);

  const walkRecursive = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || ignored.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      dirs.push(full);
      walkRecursive(full, depth + 1);
    }
  };

  for (const rawPattern of patterns) {
    const clean = rawPattern.trim().replace(/^['"]|['"]$/g, '').replace(/\/+$/, '');
    if (!clean || clean.startsWith('!')) continue;

    if (clean.endsWith('/**')) {
      const base = path.join(rootDir, clean.slice(0, -3));
      if (fs.existsSync(base) && fs.statSync(base).isDirectory()) {
        walkRecursive(base, 0);
      }
    } else if (clean.endsWith('/*')) {
      const base = path.join(rootDir, clean.slice(0, -2));
      if (fs.existsSync(base) && fs.statSync(base).isDirectory()) {
        try {
          for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
            if (ent.isDirectory() && !ignored.has(ent.name)) {
              dirs.push(path.join(base, ent.name));
            }
          }
        } catch {
          // ignore
        }
      }
    } else {
      const full = path.join(rootDir, clean);
      if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
        dirs.push(full);
      }
    }
  }

  return Array.from(new Set(dirs));
}

function discoverNodeWorkspacePackages(rootDir: string): string[] {
  const patterns: string[] = [];

  const rootPkg = path.join(rootDir, 'package.json');
  if (fs.existsSync(rootPkg)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(rootPkg, 'utf8'));
      if (Array.isArray(parsed.workspaces)) {
        patterns.push(...parsed.workspaces.filter((s: unknown) => typeof s === 'string'));
      } else if (
        parsed.workspaces &&
        Array.isArray(parsed.workspaces.packages)
      ) {
        patterns.push(
          ...parsed.workspaces.packages.filter((s: unknown) => typeof s === 'string')
        );
      }
    } catch {
      // ignore
    }
  }

  const pnpmWs = path.join(rootDir, 'pnpm-workspace.yaml');
  if (fs.existsSync(pnpmWs)) {
    try {
      const raw = fs.readFileSync(pnpmWs, 'utf8');
      const lines = raw.split(/\r?\n/);
      let inPackages = false;
      for (const line of lines) {
        if (/^\s*packages\s*:\s*$/.test(line)) {
          inPackages = true;
          continue;
        }
        if (inPackages) {
          if (/^\S/.test(line) && !/^\s*#/.test(line)) {
            inPackages = false;
            continue;
          }
          const item = line.match(/^\s*-\s*["']?([^"'\r\n#]+)["']?/);
          if (item) patterns.push(item[1].trim());
        }
      }
    } catch {
      // ignore
    }
  }

  const memberDirs = expandWorkspaceDirPatterns(rootDir, patterns);
  return memberDirs
    .map((dir) => path.join(dir, 'package.json'))
    .filter((p) => fs.existsSync(p));
}

function updateSinglePackageJson(
  rootDir: string,
  fullPath: string,
  dryRun = false
): FileChange | null {
  if (!fs.existsSync(fullPath)) return null;
  const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/');

  const raw = fs.readFileSync(fullPath, 'utf8');
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  const targetValue = 'SEE LICENSE IN LICENSE';
  if (parsed.license === targetValue) {
    return {
      relativePath: rel,
      action: 'unchanged',
      summary: `${rel} license already set to "SEE LICENSE IN LICENSE"`,
    };
  }

  parsed.license = targetValue;
  const indent = detectIndent(raw);
  const trailingNewline = raw.endsWith('\r\n') ? '\r\n' : '\n';
  const updated = JSON.stringify(parsed, null, indent) + trailingNewline;

  if (!dryRun) {
    fs.writeFileSync(fullPath, updated, 'utf8');
  }

  return {
    relativePath: rel,
    action: 'updated',
    summary: `Set "license": "SEE LICENSE IN LICENSE" in ${rel}`,
  };
}

/**
 * Surgically updates root package.json + any npm/yarn/pnpm workspace package.json files
 */
export function updatePackageJsonForMitnc(
  rootDir: string,
  dryRun = false
): FileChange[] {
  const changes: FileChange[] = [];
  const rootPkg = path.join(rootDir, 'package.json');
  const rootRes = updateSinglePackageJson(rootDir, rootPkg, dryRun);
  if (rootRes) changes.push(rootRes);

  for (const wsPkg of discoverNodeWorkspacePackages(rootDir)) {
    const res = updateSinglePackageJson(rootDir, wsPkg, dryRun);
    if (res) changes.push(res);
  }

  return changes;
}

/**
 * Updates composer.json -> "license": "LicenseRef-MITNC-1.0"
 */
export function updateComposerJsonForMitnc(
  rootDir: string,
  dryRun = false
): FileChange | null {
  const rel = 'composer.json';
  const full = path.join(rootDir, rel);
  if (!fs.existsSync(full)) return null;

  const raw = fs.readFileSync(full, 'utf8');
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  const targetValue = 'LicenseRef-MITNC-1.0';
  if (parsed.license === targetValue) {
    return {
      relativePath: rel,
      action: 'unchanged',
      summary: 'composer.json license already set to "LicenseRef-MITNC-1.0"',
    };
  }

  parsed.license = targetValue;
  const indent = detectIndent(raw);
  const trailingNewline = raw.endsWith('\r\n') ? '\r\n' : '\n';
  const updated = JSON.stringify(parsed, null, indent) + trailingNewline;

  if (!dryRun) {
    fs.writeFileSync(full, updated, 'utf8');
  }

  return {
    relativePath: rel,
    action: 'updated',
    summary: 'Set "license": "LicenseRef-MITNC-1.0" in composer.json',
  };
}

/**
 * Helper to transform a specific TOML section cleanly without mangling comments or other tables.
 */
function transformTomlSection(
  raw: string,
  sectionNames: string[],
  transformer: (sectionBody: string, sectionHeader: string) => string
): string {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  const out: string[] = [];

  let currentHeader: string | null = null;
  let currentBuffer: string[] = [];

  const flush = () => {
    if (currentHeader !== null) {
      const cleanName = currentHeader.replace(/^\[+|\]+$/g, '').trim();
      const body = currentBuffer.join(eol);
      if (sectionNames.includes(cleanName)) {
        const transformed = transformer(body, cleanName);
        out.push(...transformed.split(/\r?\n/));
      } else {
        out.push(...currentBuffer);
      }
    } else if (currentBuffer.length > 0) {
      out.push(...currentBuffer);
    }
    currentBuffer = [];
  };

  for (const line of lines) {
    const headerMatch = line.match(/^\s*(\[[^\]]+\])\s*(?:#.*)?$/);
    if (headerMatch) {
      flush();
      currentHeader = headerMatch[1];
      out.push(line);
    } else {
      currentBuffer.push(line);
    }
  }
  flush();

  return out.join(eol);
}

function extractCargoWorkspaceMembers(cargoRaw: string): string[] {
  const members: string[] = [];
  const wsSectionMatch = cargoRaw.match(
    /^\s*\[workspace\]\s*(?:#.*)?\r?\n([\s\S]*?)(?=^\s*\[|\Z)/m
  );
  if (!wsSectionMatch) return members;

  const membersMatch = wsSectionMatch[1].match(
    /^\s*members\s*=\s*\[([\s\S]*?)\]/m
  );
  if (!membersMatch) return members;

  const strRegex = /"([^"]+)"|'([^']+)'/g;
  let m: RegExpExecArray | null;
  while ((m = strRegex.exec(membersMatch[1])) !== null) {
    members.push((m[1] || m[2]).trim());
  }
  return members;
}

function updateSingleCargoToml(
  rootDir: string,
  fullPath: string,
  isWorkspaceMember: boolean,
  hasRootWorkspacePackage: boolean,
  dryRun = false
): FileChange | null {
  if (!fs.existsSync(fullPath)) return null;
  const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/');
  const raw = fs.readFileSync(fullPath, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';

  const updated = transformTomlSection(
    raw,
    ['package', 'workspace.package'],
    (body) => {
      const lines = body.split(/\r?\n/);
      let hasLicenseFile = false;
      let replacedInline = false;
      const result: string[] = [];

      for (const line of lines) {
        // In Cargo workspace members, `license.workspace = true` breaks once root replaces `license` with `license-file`!
        if (/^\s*license\.workspace\s*=\s*true/.test(line)) {
          if (isWorkspaceMember && hasRootWorkspacePackage) {
            result.push('license-file.workspace = true');
            hasLicenseFile = true;
          } else {
            result.push('license-file = "LICENSE"');
            hasLicenseFile = true;
          }
          continue;
        }

        if (/^\s*license-file\.workspace\s*=\s*true/.test(line)) {
          hasLicenseFile = true;
          result.push(line);
          continue;
        }

        if (/^\s*license-file\s*=/.test(line)) {
          if (!hasLicenseFile) {
            const relLicense =
              isWorkspaceMember && !hasRootWorkspacePackage
                ? path.relative(path.dirname(fullPath), path.join(rootDir, 'LICENSE')).replace(/\\/g, '/')
                : 'LICENSE';
            result.push(`license-file = "${relLicense}"`);
            hasLicenseFile = true;
          }
          continue;
        }

        if (/^\s*license\s*=/.test(line)) {
          if (!hasLicenseFile && !replacedInline) {
            const relLicense =
              isWorkspaceMember && !hasRootWorkspacePackage
                ? path.relative(path.dirname(fullPath), path.join(rootDir, 'LICENSE')).replace(/\\/g, '/')
                : 'LICENSE';
            result.push(
              isWorkspaceMember && hasRootWorkspacePackage
                ? 'license-file.workspace = true'
                : `license-file = "${relLicense}"`
            );
            hasLicenseFile = true;
            replacedInline = true;
          }
          continue;
        }

        result.push(line);
      }

      if (!hasLicenseFile) {
        let insertIdx = result.findIndex((l) => /^\s*version\s*=/.test(l));
        if (insertIdx === -1) {
          insertIdx = result.findIndex((l) => /^\s*name\s*=/.test(l));
        }
        const entry =
          isWorkspaceMember && hasRootWorkspacePackage
            ? 'license-file.workspace = true'
            : 'license-file = "LICENSE"';
        if (insertIdx !== -1) {
          result.splice(insertIdx + 1, 0, entry);
        } else {
          result.unshift(entry);
        }
      }

      return result.join(eol);
    }
  );

  if (updated === raw) {
    return {
      relativePath: rel,
      action: 'unchanged',
      summary: `${rel} already configured for license-file`,
    };
  }

  if (!dryRun) {
    fs.writeFileSync(fullPath, updated, 'utf8');
  }

  return {
    relativePath: rel,
    action: 'updated',
    summary: isWorkspaceMember && hasRootWorkspacePackage
      ? `Updated ${rel} to license-file.workspace = true`
      : `Set license-file = "LICENSE" (removed conflicting SPDX license key) in ${rel}`,
  };
}

/**
 * Surgically updates root Cargo.toml AND Cargo workspace member crates!
 */
export function updateCargoTomlForMitnc(
  rootDir: string,
  dryRun = false
): FileChange[] {
  const full = path.join(rootDir, 'Cargo.toml');
  if (!fs.existsSync(full)) return [];

  const changes: FileChange[] = [];
  const rootRaw = fs.readFileSync(full, 'utf8');
  const hasRootWorkspacePackage = /^\s*\[workspace\.package\]\s*(?:#.*)?$/m.test(
    rootRaw
  );
  const memberPatterns = extractCargoWorkspaceMembers(rootRaw);

  const rootRes = updateSingleCargoToml(
    rootDir,
    full,
    false,
    hasRootWorkspacePackage,
    dryRun
  );
  if (rootRes) changes.push(rootRes);

  if (memberPatterns.length > 0) {
    const memberDirs = expandWorkspaceDirPatterns(rootDir, memberPatterns);
    for (const dir of memberDirs) {
      const memberCargo = path.join(dir, 'Cargo.toml');
      if (memberCargo === full || !fs.existsSync(memberCargo)) continue;
      const res = updateSingleCargoToml(
        rootDir,
        memberCargo,
        true,
        hasRootWorkspacePackage,
        dryRun
      );
      if (res) changes.push(res);
    }
  }

  return changes;
}

/**
 * Surgically updates pyproject.toml (PEP 639):
 * Sets `license = "LicenseRef-MITNC-1.0"` and `license-files = ["LICENSE"]` in [project],
 * or updates [tool.poetry] if [project] is absent.
 */
export function updatePyprojectTomlForMitnc(
  rootDir: string,
  dryRun = false
): FileChange | null {
  const rel = 'pyproject.toml';
  const full = path.join(rootDir, rel);
  if (!fs.existsSync(full)) return null;

  const raw = fs.readFileSync(full, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';

  let cleaned = raw.replace(
    /^\s*\[project\.license\]\s*\r?\n(?:^(?!\s*\[).*\r?\n?)*/gm,
    ''
  );

  const hasProjectTable = /^\s*\[project\]\s*(?:#.*)?$/m.test(cleaned);

  if (hasProjectTable) {
    cleaned = transformTomlSection(cleaned, ['project'], (body) => {
      const lines = body.split(/\r?\n/);
      let wroteLicense = false;
      let wroteLicenseFiles = false;
      const result: string[] = [];

      for (const line of lines) {
        if (/^\s*license\s*=/.test(line)) {
          if (!wroteLicense) {
            result.push('license = "LicenseRef-MITNC-1.0"');
            wroteLicense = true;
          }
          continue;
        }
        if (/^\s*license-files\s*=/.test(line)) {
          if (!wroteLicenseFiles) {
            result.push('license-files = ["LICENSE"]');
            wroteLicenseFiles = true;
          }
          continue;
        }
        result.push(line);
      }

      if (!wroteLicense) {
        let insertIdx = result.findIndex((l) => /^\s*version\s*=/.test(l));
        if (insertIdx === -1) {
          insertIdx = result.findIndex((l) => /^\s*name\s*=/.test(l));
        }
        const pos = insertIdx !== -1 ? insertIdx + 1 : 0;
        result.splice(pos, 0, 'license = "LicenseRef-MITNC-1.0"');
        if (!wroteLicenseFiles) {
          result.splice(pos + 1, 0, 'license-files = ["LICENSE"]');
          wroteLicenseFiles = true;
        }
      } else if (!wroteLicenseFiles) {
        const licIdx = result.findIndex((l) => /^\s*license\s*=/.test(l));
        result.splice(licIdx + 1, 0, 'license-files = ["LICENSE"]');
      }

      return result.join(eol);
    });
  } else if (/^\s*\[tool\.poetry\]\s*(?:#.*)?$/m.test(cleaned)) {
    cleaned = transformTomlSection(cleaned, ['tool.poetry'], (body) => {
      const lines = body.split(/\r?\n/);
      let wroteLicense = false;
      const result = lines.map((line) => {
        if (/^\s*license\s*=/.test(line)) {
          wroteLicense = true;
          return 'license = "LicenseRef-MITNC-1.0"';
        }
        return line;
      });
      if (!wroteLicense) {
        result.unshift('license = "LicenseRef-MITNC-1.0"');
      }
      return result.join(eol);
    });
  }

  if (cleaned === raw) {
    return {
      relativePath: rel,
      action: 'unchanged',
      summary: 'pyproject.toml already configured for LicenseRef-MITNC-1.0',
    };
  }

  if (!dryRun) {
    fs.writeFileSync(full, cleaned, 'utf8');
  }

  return {
    relativePath: rel,
    action: 'updated',
    summary:
      'Set PEP 639 license = "LicenseRef-MITNC-1.0" and license-files = ["LICENSE"] in pyproject.toml',
  };
}

/**
 * Surgically updates Hugging Face Model/Dataset Card README.md YAML frontmatter:
 * license: other
 * license_name: mitnc-1.0
 * license_link: LICENSE
 */
export function updateHuggingFaceReadmeForMitnc(
  rootDir: string,
  dryRun = false
): FileChange | null {
  const rel = 'README.md';
  const full = path.join(rootDir, rel);
  if (!fs.existsSync(full)) return null;

  const raw = fs.readFileSync(full, 'utf8');
  if (!isHuggingFaceCardReadme(raw)) return null;

  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;

  const fmLines = match[1].split(/\r?\n/);
  const filtered: string[] = [];
  for (const line of fmLines) {
    if (/^\s*(?:license|license_name|license_link)\s*:/.test(line)) {
      continue;
    }
    filtered.push(line);
  }

  filtered.push('license: other');
  filtered.push('license_name: mitnc-1.0');
  filtered.push('license_link: LICENSE');

  const newFrontmatter = `---${eol}${filtered.join(eol)}${eol}---`;
  const updated = newFrontmatter + raw.slice(match[0].length);

  if (updated === raw) {
    return {
      relativePath: rel,
      action: 'unchanged',
      summary: 'Hugging Face README.md frontmatter already uses mitnc-1.0',
    };
  }

  if (!dryRun) {
    fs.writeFileSync(full, updated, 'utf8');
  }

  return {
    relativePath: rel,
    action: 'updated',
    summary:
      'Updated Hugging Face Model/Dataset Card YAML frontmatter (license: other, license_name: mitnc-1.0)',
  };
}

export function updateAllManifestsForMitnc(
  rootDir: string,
  dryRun = false
): FileChange[] {
  const changes: FileChange[] = [];
  changes.push(...updatePackageJsonForMitnc(rootDir, dryRun));
  changes.push(...updateCargoTomlForMitnc(rootDir, dryRun));

  for (const fn of [
    updatePyprojectTomlForMitnc,
    updateComposerJsonForMitnc,
    updateHuggingFaceReadmeForMitnc,
  ]) {
    const res = fn(rootDir, dryRun);
    if (res) changes.push(res);
  }
  return changes;
}
