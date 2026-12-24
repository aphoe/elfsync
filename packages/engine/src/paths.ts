import path from 'node:path';
import type { ItemRecord, VersionRecord } from './types';

export function toPosix(value: string): string {
  return value.replace(/\\/g, '/');
}

export function normalizeRelativePath(value: string): string {
  const posix = toPosix(value).replace(/^\.\//, '').replace(/^\/+/, '');
  if (!posix) return '';
  const normalized = path.posix.normalize(posix);
  if (normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) {
    throw new Error(`Unsafe relative path: ${value}`);
  }
  return normalized === '.' ? '' : normalized;
}

function sanitizeSegment(value: string): string {
  return value
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/[. ]+$/g, '')
    .trim();
}

/** Convert an absolute Windows path into the readable path used in Drive. */
export function drivePathFromAbsolute(absolutePath: string): string {
  const normalized = path.resolve(absolutePath).replace(/\\/g, '/');
  return normalized
    .replace(/^([A-Za-z]):/, '$1')
    .replace(/^\/+/, '')
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => sanitizeSegment(segment) || '_')
    .join('/');
}

export function sanitizeDeviceName(deviceName: string): string {
  return sanitizeSegment(deviceName).replace(/\s+/g, '-') || 'computer';
}

export function remoteBaseForBackup(deviceName: string, itemRoot: string): string {
  return `${sanitizeDeviceName(deviceName)}/${drivePathFromAbsolute(itemRoot)}`;
}

export function remoteBaseForSync(itemName: string, suffix?: string): string {
  const safe = sanitizeSegment(itemName) || 'item';
  return `Synced/${safe}${suffix ? `-${suffix}` : ''}`;
}

/** Full readable path inside the vault for a file, without the .enc suffix. */
export function remoteFilePath(item: Pick<ItemRecord, 'remoteBase'>, relativePath: string): string {
  return `${item.remoteBase}/${normalizeRelativePath(relativePath)}`;
}

export function currentObjectPath(item: ItemRecord, relativePath: string): string {
  return `files/${remoteFilePath(item, relativePath)}.enc`;
}

export function deletedObjectPath(item: ItemRecord, relativePath: string): string {
  return `deleted/${remoteFilePath(item, relativePath)}.enc`;
}

export function formatVersionStamp(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return 'unknown-date';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}_${pad(
    date.getUTCHours(),
  )}${pad(date.getUTCMinutes())}`;
}

export function historyObjectPath(
  item: ItemRecord,
  relativePath: string,
  version: Pick<VersionRecord, 'createdAt' | 'id'>,
  collisionIndex = 0,
): string {
  const stamp = formatVersionStamp(version.createdAt);
  const suffix = collisionIndex > 0 ? `-${collisionIndex}` : '';
  return `history/${remoteFilePath(item, relativePath)}.${stamp}${suffix}.enc`;
}

export function formatDateOnly(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return 'unknown-date';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** Name a binary/sync conflict copy like `budget (conflict from OFFICE-PC 2026-12-23).xlsx`. */
export function conflictCopyRelativePath(
  originalRelativePath: string,
  sourceDeviceName: string,
  sourceDateIso: string,
  copyNumber = 0,
): string {
  const posix = normalizeRelativePath(originalRelativePath);
  const dir = path.posix.dirname(posix);
  const base = path.posix.basename(posix);
  const ext = path.posix.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  const device = sanitizeSegment(sourceDeviceName).replace(/\s+/g, '-') || 'another-PC';
  const date = formatDateOnly(sourceDateIso);
  const suffix = copyNumber > 0 ? ` ${copyNumber + 1}` : '';
  const name = `${stem} (conflict from ${device} ${date})${suffix}${ext}`;
  return dir === '.' ? name : `${dir}/${name}`;
}

export function originalAbsolutePath(
  item: Pick<ItemRecord, 'originalRoot'>,
  relativePath: string,
): string {
  return path.join(item.originalRoot, ...normalizeRelativePath(relativePath).split('/'));
}

function comparablePath(value: string): string {
  const resolved = path.resolve(value).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Apply root mappings to an original root. Exact mappings win; a mapping on a
 * parent folder replaces that prefix. Mapping matching is case-insensitive on
 * Windows.
 */
export function mapOriginalRoot(
  originalRoot: string,
  rootMappings: Record<string, string> | undefined,
): string {
  if (!rootMappings) return originalRoot;
  const resolvedOriginal = path.resolve(originalRoot).replace(/[\\/]+$/, '');
  const targetComparable = process.platform === 'win32' ? resolvedOriginal.toLowerCase() : resolvedOriginal;
  let bestLength = -1;
  let bestTo: string | null = null;
  let bestSuffix = '';

  for (const [from, to] of Object.entries(rootMappings)) {
    if (!from || !to) continue;
    const resolvedFrom = path.resolve(from).replace(/[\\/]+$/, '');
    const fromComparable = process.platform === 'win32' ? resolvedFrom.toLowerCase() : resolvedFrom;
    if (targetComparable === fromComparable) {
      if (fromComparable.length > bestLength) {
        bestLength = fromComparable.length;
        bestTo = to;
        bestSuffix = '';
      }
      continue;
    }
    const prefix = fromComparable.endsWith(path.sep) ? fromComparable : `${fromComparable}${path.sep}`;
    if (targetComparable.startsWith(prefix)) {
      // Slice the original-cased path using the matched prefix length so the
      // restored folder keeps its original capitalisation.
      const suffix = resolvedOriginal.slice(prefix.length);
      if (prefix.length > bestLength) {
        bestLength = prefix.length;
        bestTo = to;
        bestSuffix = suffix;
      }
    }
  }

  if (!bestTo) return originalRoot;
  return bestSuffix ? path.join(bestTo, bestSuffix) : bestTo;
}

export function restoreDestination(
  originalRoot: string,
  relativePath: string,
  rootMappings?: Record<string, string>,
): string {
  const mappedRoot = mapOriginalRoot(originalRoot, rootMappings);
  return path.join(mappedRoot, ...normalizeRelativePath(relativePath).split('/'));
}

/**
 * Propose a new location for a root when the Windows username changed. Returns
 * the original root unchanged when no safe proposal exists.
 */
export function suggestMappedRoot(
  originalRoot: string,
  currentHomeDir: string,
  currentUsername?: string,
): string {
  const match = /^([A-Za-z]:\\Users\\)([^\\]+)(.*)$/i.exec(originalRoot);
  if (!match || !currentHomeDir) return originalRoot;
  const oldUsername = match[2] ?? '';
  const rest = match[3] ?? '';
  if (currentUsername && oldUsername.toLowerCase() === currentUsername.toLowerCase()) {
    return originalRoot;
  }
  const normalizedHome = path.resolve(currentHomeDir);
  return `${normalizedHome}${rest}`;
}

export function backupDownloadRelativePath(
  item: Pick<ItemRecord, 'remoteBase'>,
  relativePath: string,
): string {
  return remoteFilePath(item, relativePath);
}
