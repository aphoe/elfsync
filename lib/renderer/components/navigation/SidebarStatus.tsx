import { AlertTriangle, Pause, Play, RefreshCw, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import type { EngineSnapshot } from '../../../common/engine/types';
import { computeTrayState } from '../../../common/status';
import { relativeTime } from '../../format';
import { Spinner } from '../feedback/Spinner';
import { Button } from '../forms/Button';

export interface SidebarStatusProps {
  snapshot: EngineSnapshot;
  actionBusy: string | null;
  onBackupNow: () => void;
  onTogglePause: () => void;
}

export function SidebarStatus({
  snapshot,
  actionBusy,
  onBackupNow,
  onTogglePause,
}: SidebarStatusProps): ReactNode {
  const trayState = computeTrayState(snapshot);
  return (
    <div className={`sidebar__status sidebar__status--${trayState.status}`} data-testid="sidebar-status">
      <div className="sidebar__status-top">
        <span className={`status-orb status-orb--${trayState.status}`}>
          {trayState.status === 'idle' ? (
            <ShieldCheck size={16} />
          ) : trayState.status === 'working' ? (
            <Spinner size={15} />
          ) : trayState.status === 'paused' ? (
            <Pause size={15} />
          ) : (
            <AlertTriangle size={15} />
          )}
        </span>
        <div>
          <strong>{trayState.label}</strong>
          <span>
            {snapshot.queueCount > 0
              ? `${snapshot.queueCount} change${snapshot.queueCount === 1 ? '' : 's'} queued`
              : `Last backup ${relativeTime(snapshot.lastBackupAt)}`}
          </span>
        </div>
      </div>
      <div className="sidebar__status-actions">
        <Button
          variant="sidebar-primary"
          data-testid="sidebar-backup-now"
          disabled={actionBusy !== null}
          onClick={onBackupNow}
          icon={actionBusy === 'backup' ? <Spinner size={15} /> : <RefreshCw size={15} />}
        >
          Back up now
        </Button>
        <Button
          variant="sidebar-ghost"
          data-testid="sidebar-pause-resume"
          disabled={actionBusy !== null}
          onClick={onTogglePause}
          aria-label={snapshot.pausedGlobal ? 'Resume backups' : 'Pause backups'}
          title={snapshot.pausedGlobal ? 'Resume backups' : 'Pause backups'}
          icon={snapshot.pausedGlobal ? <Play size={15} /> : <Pause size={15} />}
        />
      </div>
    </div>
  );
}
