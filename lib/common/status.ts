import type { EngineSnapshot } from './engine/types';

export type TrayStatus = 'idle' | 'working' | 'paused' | 'attention';

export interface TrayState {
  status: TrayStatus;
  label: string;
  tooltip: string;
}

export function computeTrayState(snapshot: EngineSnapshot | null): TrayState {
  if (!snapshot || !snapshot.configured || !snapshot.unlocked) {
    return { status: 'idle', label: 'Not set up yet', tooltip: 'ElfSync — not set up yet' };
  }
  const paused =
    snapshot.pausedGlobal ||
    snapshot.issues.diskFull ||
    Boolean(snapshot.issues.rootIssue) ||
    snapshot.items.some((item) => item.status === 'paused');
  if (paused) {
    return {
      status: 'paused',
      label: snapshot.pausedGlobal ? 'Backups paused' : 'Needs attention: paused',
      tooltip: 'ElfSync — paused',
    };
  }
  const attention =
    snapshot.conflicts.length > 0 ||
    snapshot.issues.authLost ||
    snapshot.issues.destinationFull ||
    snapshot.items.some((item) => item.status === 'conflict' || item.status === 'error');
  if (attention) {
    return {
      status: 'attention',
      label: snapshot.conflicts.length > 0 ? 'A conflict needs a decision' : 'Needs attention',
      tooltip: 'ElfSync — needs attention',
    };
  }
  const working =
    snapshot.queueCount > 0 ||
    snapshot.processingFiles.length > 0 ||
    snapshot.items.some((item) => item.status === 'uploading' || item.status === 'waiting_for_connection');
  if (working) {
    return { status: 'working', label: 'Backing up changes…', tooltip: 'ElfSync — working' };
  }
  return { status: 'idle', label: 'Everything is backed up', tooltip: 'ElfSync — all files are quietly kept' };
}
