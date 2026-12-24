import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import ignore from 'ignore';

/** Default rules applied to every new protected folder (SPEC section 3). */
export const DEFAULT_IGNORE_RULES: string[] = [
  'node_modules/',
  '.git/',
  '*.tmp',
  '~$*',
  'Thumbs.db',
];

function cleanRules(rules: string[]): string[] {
  return rules
    .flatMap((rule) => String(rule).split(/\r?\n/))
    .map((rule) => rule.trim())
    .filter((rule) => rule.length > 0 && !rule.startsWith('#'));
}

/** Compile gitignore-syntax rules into a matcher for relative POSIX paths. */
export function createIgnoreMatcher(rules: string[]): (relativePath: string) => boolean {
  const matcher = ignore().add(cleanRules(rules));
  return (relativePath: string): boolean => {
    const normalized = relativePath
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
      .replace(/^\/+/, '');
    if (!normalized) return false;
    try {
      return matcher.ignores(normalized);
    } catch {
      return false;
    }
  };
}

export interface IgnorePreview {
  skipped: string[];
  kept: string[];
}

/**
 * Walk a folder and list what the proposed rules would skip. Symlinks are not
 * followed, matching the watcher and backup scanner.
 */
export async function previewIgnore(rootDir: string, rules: string[]): Promise<IgnorePreview> {
  const isIgnored = createIgnoreMatcher(rules);
  const skipped: string[] = [];
  const kept: string[] = [];

  async function walk(relativeDir: string): Promise<void> {
    const absoluteDir = relativeDir ? path.join(rootDir, ...relativeDir.split('/')) : rootDir;
    let entries;
    try {
      entries = await readdir(absoluteDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
      const absolute = path.join(absoluteDir, entry.name);
      let stats;
      try {
        stats = await lstat(absolute);
      } catch {
        continue;
      }
      if (stats.isSymbolicLink()) continue;
      if (stats.isDirectory()) {
        if (isIgnored(`${relative}/`)) {
          // List the files under the skipped directory as skipped so the rule
          // preview shows exactly what would be left out.
          await listAllAsSkipped(absolute, relative, skipped);
          continue;
        }
        await walk(relative);
      } else if (stats.isFile()) {
        if (isIgnored(relative)) skipped.push(relative);
        else kept.push(relative);
      }
    }
  }

  await walk('');
  return { skipped: skipped.sort(), kept: kept.sort() };
}

async function listAllAsSkipped(
  absoluteDir: string,
  relativeDir: string,
  output: string[],
): Promise<void> {
  let entries;
  try {
    entries = await readdir(absoluteDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const relative = `${relativeDir}/${entry.name}`;
    const absolute = path.join(absoluteDir, entry.name);
    let stats;
    try {
      stats = await lstat(absolute);
    } catch {
      continue;
    }
    if (stats.isDirectory()) await listAllAsSkipped(absolute, relative, output);
    else if (stats.isFile()) output.push(relative);
  }
}
