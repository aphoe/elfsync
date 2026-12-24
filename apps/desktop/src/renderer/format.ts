import type { ItemStatus, VersionView } from '../../../../packages/engine/src/types';

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function relativeTime(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return 'Never';
  const time = new Date(iso).getTime();
  if (!Number.isFinite(time)) return 'Unknown';
  const diff = Math.max(0, nowMs - time);
  const seconds = Math.floor(diff / 1000);
  if (seconds < 45) return 'Just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days}d ago`;
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(time));
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

export function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

export function shortHash(hash: string | null | undefined): string {
  if (!hash) return '—';
  return `${hash.slice(0, 8)}…`;
}

export interface StatusMeta {
  label: string;
  tone: 'ok' | 'working' | 'waiting' | 'paused' | 'conflict' | 'error';
}

export function statusMeta(status: ItemStatus): StatusMeta {
  switch (status) {
    case 'backed_up':
      return { label: 'Backed up', tone: 'ok' };
    case 'uploading':
      return { label: 'Uploading', tone: 'working' };
    case 'waiting_for_connection':
      return { label: 'Waiting for connection', tone: 'waiting' };
    case 'paused':
      return { label: 'Paused', tone: 'paused' };
    case 'conflict':
      return { label: 'Conflict', tone: 'conflict' };
    case 'error':
      return { label: 'Error', tone: 'error' };
  }
}

export function basename(value: string): string {
  const parts = value.split(/[\\/]/);
  return parts[parts.length - 1] || value;
}

export function dirname(value: string): string {
  const index = Math.max(value.lastIndexOf('\\'), value.lastIndexOf('/'));
  return index > 0 ? value.slice(0, index) : value;
}

export function pauseReasonText(reason: string | undefined): string | null {
  switch (reason) {
    case 'missing_root':
      return 'This file or folder is missing (is the drive unplugged?). Nothing was deleted from your backup. Reconnect it, then resume.';
    case 'mass_change':
      return 'More than 50 files and over 30% of this item changed or vanished in a few minutes. ElfSync paused it to protect your backup. Review the folder, then resume.';
    case 'paused':
      return 'This item is paused.';
    default:
      return reason ? `Paused: ${reason}` : null;
  }
}

export interface VersionGroup {
  representative: VersionView;
  savesInGroup: number;
}

/** Collapse saves in the same 10-minute window into one history entry. */
export function groupVersionsForHistory(versions: VersionView[]): VersionGroup[] {
  const seen = new Map<string, VersionGroup>();
  const order: VersionGroup[] = [];
  for (const version of versions) {
    const existing = seen.get(version.versionGroupId);
    if (existing) {
      existing.savesInGroup += 1;
      if (version.isCurrent) existing.representative = version;
      continue;
    }
    const group = { representative: version, savesInGroup: 1 };
    seen.set(version.versionGroupId, group);
    order.push(group);
  }
  return order;
}

export function modeLabel(mode: 'backup' | 'sync'): string {
  return mode === 'sync' ? 'Sync' : 'Backup';
}

export function kindLabel(kind: string): string {
  switch (kind) {
    case 'merge':
      return 'Auto-merged';
    case 'resolution':
      return 'Resolved';
    case 'conflict-copy':
      return 'Conflict copy';
    case 'tombstone':
      return 'Deleted';
    default:
      return 'Saved change';
  }
}
