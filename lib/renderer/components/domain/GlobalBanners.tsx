import {
  AlertTriangle,
  Cloud,
  CloudOff,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { AuthStatus } from '../../../common/api';
import type { EngineSnapshot } from '../../../common/engine/types';
import { Banner } from '../feedback/Banner';
import { Spinner } from '../feedback/Spinner';
import { Button } from '../forms/Button';

export interface GlobalBannersProps {
  snapshot: EngineSnapshot;
  auth: AuthStatus;
  googleConfigured: boolean;
  testMode: boolean;
  actionBusy: string | null;
  onBackupNow: () => void;
  onTogglePause: () => void;
  onSignInAgain: () => void;
  onRecoverRoot: () => void;
  onResumeFromDiskFull: () => void;
}

export function GlobalBanners({
  snapshot,
  auth,
  googleConfigured,
  testMode,
  actionBusy,
  onBackupNow,
  onTogglePause,
  onSignInAgain,
  onRecoverRoot,
  onResumeFromDiskFull,
}: GlobalBannersProps): ReactNode {
  return (
    <div className="global-banners">
      {snapshot.issues.diskFull && (
        <Banner
          tone="danger"
          icon={<ShieldAlert size={19} />}
          title="Your local disk is full — backups are paused"
          description="Free some space so ElfSync can encrypt and queue changes without losing anything."
          testId="banner-disk-full"
          action={
            <Button
              variant="secondary"
              size="sm"
              data-testid="banner-resume-disk"
              disabled={actionBusy !== null}
              onClick={onResumeFromDiskFull}
              icon={actionBusy === 'resume' ? <Spinner size={14} /> : <Play size={14} />}
            >
              Resume
            </Button>
          }
        />
      )}
      {snapshot.pausedGlobal && !snapshot.issues.diskFull && (
        <Banner
          tone="warn"
          icon={<Pause size={19} />}
          title="Backups are paused"
          description="Watching is paused. Nothing was deleted and queued changes are kept."
          testId="banner-paused"
          action={
            <Button
              variant="secondary"
              size="sm"
              disabled={actionBusy !== null}
              onClick={onTogglePause}
              icon={<Play size={14} />}
            >
              Resume
            </Button>
          }
        />
      )}
      {snapshot.issues.authLost && (
        <Banner
          tone="danger"
          icon={<CloudOff size={19} />}
          title="Google access was revoked or expired"
          description="Uploads wait and the queue is kept. Sign in again to continue."
          testId="banner-auth"
          action={
            <Button
              variant="secondary"
              size="sm"
              data-testid="banner-signin"
              disabled={actionBusy !== null}
              onClick={onSignInAgain}
              icon={actionBusy === 'signin' ? <Spinner size={14} /> : <Cloud size={14} />}
            >
              Sign in again
            </Button>
          }
        />
      )}
      {snapshot.issues.destinationFull && (
        <Banner
          tone="danger"
          icon={<AlertTriangle size={19} />}
          title="Your backup destination is full"
          description="Uploads stopped and the queue is kept. ElfSync never deletes history early to make room — free space in Drive, then use Back up now."
          testId="banner-full"
          action={
            <Button
              variant="secondary"
              size="sm"
              disabled={actionBusy !== null}
              onClick={onBackupNow}
              icon={<RefreshCw size={14} />}
            >
              Try again
            </Button>
          }
        />
      )}
      {snapshot.issues.rootIssue && (
        <Banner
          tone="danger"
          icon={<AlertTriangle size={19} />}
          title={
            snapshot.issues.rootIssue === 'trashed'
              ? `The “${snapshot.folderName}” folder is in the Drive trash`
              : `The “${snapshot.folderName}” folder is missing from Drive`
          }
          description={
            snapshot.issues.rootIssue === 'trashed'
              ? 'Uploads stopped. Recover the folder from trash, or rebuild it from local files.'
              : 'Uploads stopped. Rebuild the folder from your local files to keep protecting changes.'
          }
          testId="banner-root"
          action={
            <Button
              variant="secondary"
              size="sm"
              data-testid="banner-root-action"
              disabled={actionBusy !== null}
              onClick={onRecoverRoot}
              icon={
                actionBusy === 'root' ? (
                  <Spinner size={14} />
                ) : snapshot.issues.rootIssue === 'trashed' ? (
                  <RotateCcw size={14} />
                ) : (
                  <Wrench size={14} />
                )
              }
            >
              {snapshot.issues.rootIssue === 'trashed'
                ? 'Recover from trash'
                : 'Rebuild from local files'}
            </Button>
          }
        />
      )}
      {!auth.signedIn && snapshot.configured && (googleConfigured || testMode) && (
        <Banner
          tone="warn"
          icon={<CloudOff size={19} />}
          title="Google Drive is disconnected"
          description="Queued changes stay on this computer until you connect again."
          testId="banner-signed-out"
          action={
            <Button
              variant="secondary"
              size="sm"
              disabled={actionBusy !== null}
              onClick={onSignInAgain}
              icon={<Cloud size={14} />}
            >
              Connect Google Drive
            </Button>
          }
        />
      )}
    </div>
  );
}
