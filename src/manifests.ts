import fs from 'node:fs';
import path from 'node:path';
import { FileChange } from './types.js';

function detectIndent(rawJson: string): string | number {
  const match = rawJson.match(/^[ \t]+(?=")/m);
  if (!match) return 2;
  return match[0].includes('\t') ? '\t' : match[0].length;
}

/**
 * Surgically updates package.json -> "license": "SEE LICENSE IN LICENSE"
 */
export function updatePackageJsonForMitnc(
  rootDir: string,
  dryRun = false
): FileChange | null {
  const rel = 'package.json';
  const full = path.join(rootDir, rel);
  if (!fs.existsSync(full)) return null;

  const raw = fs.readFileSync(full, 'utf8');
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
      summary: 'package.json license already set to "SEE LICENSE IN LICENSE"',
    };
  }

  parsed.license = targetValue;
  const indent = detectIndent(raw);
  const trailingNewline = raw.endsWith('\r\n')
    ? '\r\n'
    : raw.endsWith('\n')
      ? '\n'
      : '\n';
  const updated = JSON.stringify(parsed, null, indent) + trailingNewline;

  if (!dryRun) {
    fs.writeFileSync(full, updated, 'utf8');
  }

  return {
    relativePath: rel,
    action: 'updated',
    summary: 'Set "license": "SEE LICENSE IN LICENSE" in package.json',
  };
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

/**
 * Surgically updates Cargo.toml:
 * Cargo treats `license` and `license-file` as mutually exclusive!
 * Replaces `license = "..."` with `license-file = "LICENSE"` inside [package] / [workspace.package].
 */
export function updateCargoTomlForMitnc(
  rootDir: string,
  dryRun = false
): FileChange | null {
  const rel = 'Cargo.toml';
  const full = path.join(rootDir, rel);
  if (!fs.existsSync(full)) return null;

  const raw = fs.readFileSync(full, 'utf8');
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
        // Leave `license.workspace = true` or `license-file.workspace = true` untouched in subcrates
        if (/^\s*license(?:-file)?\.workspace\s*=/.test(line)) {
          if (/license-file\.workspace/.test(line)) hasLicenseFile = true;
          result.push(line);
          continue;
        }

        if (/^\s*license-file\s*=/.test(line)) {
          if (!hasLicenseFile) {
            result.push('license-file = "LICENSE"');
            hasLicenseFile = true;
          }
          continue;
        }

        if (/^\s*license\s*=/.test(line)) {
          if (!hasLicenseFile && !replacedInline) {
            result.push('license-file = "LICENSE"');
            hasLicenseFile = true;
            replacedInline = true;
          }
          continue;
        }

        result.push(line);
      }

      if (!hasLicenseFile) {
        // Insert after name/version or at top of section
        let insertIdx = result.findIndex((l) => /^\s*version\s*=/.test(l));
        if (insertIdx === -1) {
          insertIdx = result.findIndex((l) => /^\s*name\s*=/.test(l));
        }
        if (insertIdx !== -1) {
          result.splice(insertIdx + 1, 0, 'license-file = "LICENSE"');
        } else {
          result.unshift('license-file = "LICENSE"');
        }
      }

      return result.join(eol);
    }
  );

  if (updated === raw) {
    return {
      relativePath: rel,
      action: 'unchanged',
      summary: 'Cargo.toml already points to license-file = "LICENSE"',
    };
  }

  if (!dryRun) {
    fs.writeFileSync(full, updated, 'utf8');
  }

  return {
    relativePath: rel,
    action: 'updated',
    summary: 'Set license-file = "LICENSE" (removed conflicting SPDX license key) in Cargo.toml',
  };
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

  // Remove legacy [project.license] table if present when switching to PEP 639 string expression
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
    summary: 'Set PEP 639 license = "LicenseRef-MITNC-1.0" and license-files = ["LICENSE"] in pyproject.toml',
  };
}

export function updateAllManifestsForMitnc(
  rootDir: string,
  dryRun = false
): FileChange[] {
  const changes: FileChange[] = [];
  for (const fn of [
    updatePackageJsonForMitnc,
    updateCargoTomlForMitnc,
    updatePyprojectTomlForMitnc,
    updateComposerJsonForMitnc,
  ]) {
    const res = fn(rootDir, dryRun);
    if (res) changes.push(res);
  }
  return changes;
}
