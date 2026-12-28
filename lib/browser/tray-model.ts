import { APP_NAME } from '../common/engine/constants';
import type { EngineSnapshot } from '../common/engine/types';
import { computeTrayState, type TrayStatus } from '../common/status';

export const TRAY_LOADER_FRAME_COUNT = 8;
export const TRAY_LOADER_INTERVAL_MS = 110;

export interface TrayBalloon {
  title: string;
  content: string;
}

export interface TrayUpdate {
  status: TrayStatus;
  label: string;
  tooltip: string;
  iconFile: string;
  animated: boolean;
  balloon?: TrayBalloon;
}

export function trayIconFile(status: TrayStatus, frame = 0): string {
  if (status === 'working') {
    const index = ((frame % TRAY_LOADER_FRAME_COUNT) + TRAY_LOADER_FRAME_COUNT) % TRAY_LOADER_FRAME_COUNT;
    return `build/tray-loader-${index}.png`;
  }
  return `build/tray-${status}.png`;
}

function isBackupActive(snapshot: EngineSnapshot): boolean {
  return (
    snapshot.queueCount > 0 ||
    snapshot.processingFiles.length > 0 ||
    snapshot.items.some(
      (item) => item.status === 'uploading' || item.status === 'waiting_for_connection',
    )
  );
}

function shouldShowCompletionBalloon(
  previous: EngineSnapshot | null,
  next: EngineSnapshot,
): boolean {
  if (!previous || !next.configured || !next.unlocked) return false;
  if (isBackupActive(next)) return false;
  return next.lastBackupAt !== null && next.lastBackupAt !== previous.lastBackupAt;
}

export class TrayModel {
  private previous: EngineSnapshot | null = null;
  private status: TrayStatus = 'idle';
  private frame = 0;

  update(snapshot: EngineSnapshot): TrayUpdate {
    const state = computeTrayState(snapshot);
    const balloon = shouldShowCompletionBalloon(this.previous, snapshot)
      ? {
          title: APP_NAME,
          content: 'Backup complete — all changes are safely backed up.',
        }
      : undefined;
    this.previous = snapshot;
    if (state.status !== 'working' || this.status !== 'working') this.frame = 0;
    this.status = state.status;
    const iconFile = trayIconFile(state.status, this.frame);
    return {
      ...state,
      iconFile,
      animated: state.status === 'working',
      ...(balloon ? { balloon } : {}),
    };
  }

  advanceFrame(): string {
    if (this.status !== 'working') return trayIconFile(this.status, 0);
    this.frame = (this.frame + 1) % TRAY_LOADER_FRAME_COUNT;
    return trayIconFile('working', this.frame);
  }
}
