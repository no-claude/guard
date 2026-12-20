import fs from 'node:fs';
import path from 'node:path';
import {
  ApplyOptions,
  CiGuardMode,
  CrawlerScope,
  FileChange,
  ProtectionMode,
} from './types.js';

export interface FileSnapshot {
  existed: boolean;
  content: string | null;
}

export interface PersistedShieldOptions {
  mode: ProtectionMode;
  author?: string;
  year?: string;
  crawlerScope?: CrawlerScope;
  claudeCodeBlock?: boolean;
  claudeIgnore?: boolean;
  robotsBlock?: boolean;
  tdmRep?: boolean;
  llmsTxt?: boolean;
  contributing?: boolean;
  edgeSnippets?: boolean;
  ciGuard?: CiGuardMode;
  readmeBadge?: boolean;
  forceRelicense?: boolean;
}

export interface ShieldStateFile {
  version: 1;
  enabled: boolean;
  options: PersistedShieldOptions;
  /** Snapshots captured right before Strict Mode relicensing so `off`/`toggle` can restore original LICENSE & manifests losslessly */
  backup: Record<string, FileSnapshot>;
  updatedAt: string;
}

export const STATE_REL_PATH = '.no-claude/state.json';

export function readShieldState(rootDir: string): ShieldStateFile | null {
  const full = path.join(rootDir, STATE_REL_PATH);
  if (!fs.existsSync(full)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
    if (parsed && typeof parsed === 'object' && parsed.options) {
      return parsed as ShieldStateFile;
    }
  } catch {
    // ignore corrupt state
  }
  return null;
}

export function writeShieldState(
  rootDir: string,
  state: ShieldStateFile,
  dryRun = false
): void {
  if (dryRun) return;
  const full = path.join(rootDir, STATE_REL_PATH);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

export function deleteShieldState(
  rootDir: string,
  dryRun = false
): FileChange | null {
  const full = path.join(rootDir, STATE_REL_PATH);
  if (!fs.existsSync(full)) return null;
  if (!dryRun) {
    fs.unlinkSync(full);
    const dir = path.dirname(full);
    if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
      fs.rmdirSync(dir);
    }
  }
  return {
    relativePath: STATE_REL_PATH,
    action: 'deleted',
    summary: 'Purged saved switch state and snapshots (.no-claude/state.json)',
  };
}

export function captureBackupSnapshots(
  rootDir: string,
  relativePaths: string[],
  existingBackup: Record<string, FileSnapshot> = {}
): Record<string, FileSnapshot> {
  const backup: Record<string, FileSnapshot> = { ...existingBackup };
  for (const rel of relativePaths) {
    const norm = rel.replace(/\\/g, '/');
    // Never overwrite an already-captured pre-MITNC original snapshot
    if (norm in backup) continue;
    const full = path.join(rootDir, norm);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      backup[norm] = {
        existed: true,
        content: fs.readFileSync(full, 'utf8'),
      };
    } else {
      backup[norm] = {
        existed: false,
        content: null,
      };
    }
  }
  return backup;
}

export function restoreBackupSnapshots(
  rootDir: string,
  backup: Record<string, FileSnapshot>,
  dryRun = false
): FileChange[] {
  const changes: FileChange[] = [];
  for (const [rel, snap] of Object.entries(backup)) {
    const full = path.join(rootDir, rel);
    if (snap.existed && snap.content !== null) {
      const current = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null;
      if (current !== snap.content) {
        if (!dryRun) {
          fs.mkdirSync(path.dirname(full), { recursive: true });
          fs.writeFileSync(full, snap.content, 'utf8');
        }
        changes.push({
          relativePath: rel,
          action: current === null ? 'created' : 'updated',
          summary: `Restored original pre-MITNC ${rel} from snapshot`,
        });
      }
    } else if (!snap.existed && fs.existsSync(full)) {
      if (!dryRun) {
        fs.unlinkSync(full);
      }
      changes.push({
        relativePath: rel,
        action: 'deleted',
        summary: `Removed ${rel} (did not exist before Strict Mode)`,
      });
    }
  }
  return changes;
}

export function extractPersistedOptions(
  opts: ApplyOptions,
  appliedMode: ProtectionMode
): PersistedShieldOptions {
  return {
    mode: appliedMode,
    author: opts.author,
    year: opts.year,
    crawlerScope: opts.crawlerScope,
    claudeCodeBlock: opts.claudeCodeBlock,
    claudeIgnore: opts.claudeIgnore,
    robotsBlock: opts.robotsBlock,
    tdmRep: opts.tdmRep,
    llmsTxt: opts.llmsTxt,
    contributing: opts.contributing,
    edgeSnippets: opts.edgeSnippets,
    ciGuard: opts.ciGuard,
    readmeBadge: opts.readmeBadge,
    forceRelicense: opts.forceRelicense,
  };
}
