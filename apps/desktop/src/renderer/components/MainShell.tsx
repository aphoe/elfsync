import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudOff,
  DatabaseBackup,
  FileText,
  FolderLock,
  GitMerge,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Settings as SettingsIcon,
  ShieldAlert,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { EngineSnapshot } from '../../../../../packages/engine/src/types';
import type { AppInfo, AuthStatus } from '../../shared/api';
import { computeTrayState } from '../../shared/status';
import { errorText, invoke } from '../api';
import { relativeTime } from '../format';
import { BrandMark, Spinner, type ToastItem } from './ui';
import { ActivityView } from '../views/ActivityView';
import { ConflictsView } from '../views/ConflictsView';
import { FilesView } from '../views/FilesView';
import { ItemDetailView } from '../views/ItemDetailView';
import { RestoreView } from '../views/RestoreView';
import { SettingsView } from '../views/SettingsView';

export type MainTab = 'files' | 'conflicts' | 'restore' | 'activity' | 'settings';

interface MainShellProps {
  snapshot: EngineSnapshot;
  auth: AuthStatus;
  appInfo: AppInfo;
  googleConfigured: boolean;
  testMode: boolean;
  homeInfo: { homeDir: string; username: string };
  initialTab?: MainTab;
  onAuthChange: (auth: AuthStatus) => void;
  showToast: (toast: Omit<ToastItem, 'id'>) => void;
  refreshSnapshot: () => Promise<void>;
}

const NAV_ITEMS: Array<{
  id: MainTab;
  label: string;
  icon: typeof FileText;
  hint: string;
}> = [
  { id: 'files', label: 'Files', icon: FolderLock, hint: 'Protected files and folders' },
  { id: 'conflicts', label: 'Conflicts', icon: GitMerge, hint: 'Decisions waiting for you' },
  { id: 'restore', label: 'Restore', icon: RotateCcw, hint: 'Browse and restore by path' },
  { id: 'activity', label: 'Activity', icon: Activity, hint: 'Uploads, restores and errors' },
  { id: 'settings', label: 'Settings', icon: SettingsIcon, hint: 'Account, security and limits' },
];

export function MainShell({
  snapshot,
  auth,
  appInfo,
  googleConfigured,
  testMode,
  homeInfo,
  initialTab = 'files',
  onAuthChange,
  showToast,
  refreshSnapshot,
}: MainShellProps): ReactNode {
  const [tab, setTab] = useState<MainTab>(initialTab);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);

  const trayState = computeTrayState(snapshot);
  const selectedItem = selectedItemId
    ? snapshot.items.find((item) => item.id === selectedItemId) ?? null
    : null;

  const selectTab = (next: MainTab): void => {
    setTab(next);
    setSelectedItemId(null);
  };

  const runGlobalAction = async (key: string, action: () => Promise<void>): Promise<void> => {
    setActionBusy(key);
    try {
      await action();
      await refreshSnapshot();
    } catch (err) {
      showToast({ tone: 'error', title: 'That action did not finish', body: errorText(err) });
    } finally {
      setActionBusy(null);
    }
  };

  const backupNow = (): void => {
    void runGlobalAction('backup', async () => {
      await invoke('backupNow');
      showToast({ tone: 'info', title: 'Backup check finished' });
    });
  };

  const togglePause = (): void => {
    void runGlobalAction('pause', async () => {
      await invoke(snapshot.pausedGlobal ? 'resume' : 'pause');
      showToast({
        tone: 'info',
        title: snapshot.pausedGlobal ? 'Backups resumed' : 'Backups paused',
        body: snapshot.pausedGlobal
          ? 'Watching and uploading are active again.'
          : 'Watching pauses. Nothing is deleted and the queue is kept.',
      });
    });
  };

  const signInAgain = (): void => {
    void runGlobalAction('signin', async () => {
      const next = await invoke<AuthStatus>('auth.signIn');
      onAuthChange(next);
      showToast({ tone: 'success', title: 'Google Drive connected', body: 'Queued uploads will continue.' });
    });
  };

  const recoverRoot = (): void => {
    void runGlobalAction('root', async () => {
      if (snapshot.issues.rootIssue === 'trashed') {
        await invoke('restoreRootFromTrash');
        showToast({ tone: 'success', title: 'Folder recovered from Drive trash' });
      } else {
        await invoke('rebuildFromLocal');
        showToast({
          tone: 'success',
          title: 'Backup folder rebuilt from local files',
          body: 'Encrypted files, records and vault metadata were uploaded again.',
        });
      }
    });
  };

  const resumeFromDiskFull = (): void => {
    void runGlobalAction('resume', async () => {
      await invoke('resume');
      await invoke('backupNow');
      showToast({ tone: 'success', title: 'Backups resumed' });
    });
  };

  const header =
    tab === 'files' && !selectedItem
      ? {
          eyebrow: 'Protected files',
          title: 'Your files, quietly kept.',
          description:
            'Add a file or folder once. ElfSync notices every saved change, encrypts it on this computer and copies it to your backup destination.',
        }
      : tab === 'files' && selectedItem && selectedItemId
        ? {
            eyebrow: 'Item detail',
            title: selectedItem.name,
            description: 'Version history, preview, rollback, mode and ignore rules.',
          }
        : tab === 'settings'
          ? {
              eyebrow: 'Preferences',
              title: 'Settings',
              description: 'Account, security, startup, limits and notifications. Every default lives in one place.',
            }
          : null;

  return (
    <div className="app-shell" data-testid="app-shell">
      <aside className="sidebar">
        <div className="sidebar__brand">
          <BrandMark compact />
        </div>

        <div className="sidebar__vault">
          <span className="sidebar__vault-icon">
            <DatabaseBackup size={17} />
          </span>
          <div>
            <strong>{snapshot.folderName}</strong>
            <span>
              {snapshot.vault?.destination === 'google-drive' ? 'Google Drive' : 'Test Drive'} ·{' '}
              {snapshot.device?.name ?? 'this PC'}
            </span>
          </div>
        </div>

        <nav className="sidebar__nav" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            const badge =
              item.id === 'conflicts'
                ? snapshot.conflicts.length
                : item.id === 'files'
                  ? snapshot.items.length
                  : 0;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`nav-${item.id}`}
                className={`nav-item${active ? ' nav-item--active' : ''}`}
                onClick={() => selectTab(item.id)}
                title={item.hint}
              >
                <Icon size={18} />
                <span className="nav-item__label">{item.label}</span>
                {badge > 0 && (
                  <span className={`nav-item__badge${item.id === 'conflicts' ? ' nav-item__badge--alert' : ''}`}>
                    {badge}
                  </span>
                )}
                {item.id === 'conflicts' && snapshot.conflicts.length === 0 && (
                  <span className="nav-item__ok">
                    <CheckCircle2 size={13} />
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="sidebar__spacer" />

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
            <button
              type="button"
              className="btn btn--sidebar-primary"
              data-testid="sidebar-backup-now"
              disabled={actionBusy !== null}
              onClick={backupNow}
            >
              {actionBusy === 'backup' ? <Spinner size={15} /> : <RefreshCw size={15} />} Back up now
            </button>
            <button
              type="button"
              className="btn btn--sidebar-ghost"
              data-testid="sidebar-pause-resume"
              disabled={actionBusy !== null}
              onClick={togglePause}
              aria-label={snapshot.pausedGlobal ? 'Resume backups' : 'Pause backups'}
              title={snapshot.pausedGlobal ? 'Resume backups' : 'Pause backups'}
            >
              {snapshot.pausedGlobal ? <Play size={15} /> : <Pause size={15} />}
            </button>
          </div>
        </div>
      </aside>

      <main className="main-area">
        <div className="main-scroll">
          {header && (
            <header className="view-header">
              <div>
                <span className="eyebrow">{header.eyebrow}</span>
                <h1>{header.title}</h1>
                <p>{header.description}</p>
              </div>
              <div className="view-header__right">
                {!snapshot.issues.authLost && auth.signedIn && (
                  <span className="destination-chip">
                    <Cloud size={15} />
                    {auth.account.email ?? auth.account.name ?? 'Google Drive'}
                    <span className="destination-chip__dot" />
                  </span>
                )}
              </div>
            </header>
          )}

          <div className="global-banners">
            {snapshot.issues.diskFull && (
              <div className="banner banner--danger" data-testid="banner-disk-full">
                <ShieldAlert size={19} />
                <div>
                  <strong>Your local disk is full — backups are paused</strong>
                  <span>Free some space so ElfSync can encrypt and queue changes without losing anything.</span>
                </div>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  data-testid="banner-resume-disk"
                  disabled={actionBusy !== null}
                  onClick={resumeFromDiskFull}
                >
                  {actionBusy === 'resume' ? <Spinner size={14} /> : <Play size={14} />} Resume
                </button>
              </div>
            )}
            {snapshot.pausedGlobal && !snapshot.issues.diskFull && (
              <div className="banner banner--warn" data-testid="banner-paused">
                <Pause size={19} />
                <div>
                  <strong>Backups are paused</strong>
                  <span>Watching is paused. Nothing was deleted and queued changes are kept.</span>
                </div>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={actionBusy !== null}
                  onClick={togglePause}
                >
                  <Play size={14} /> Resume
                </button>
              </div>
            )}
            {snapshot.issues.authLost && (
              <div className="banner banner--danger" data-testid="banner-auth">
                <CloudOff size={19} />
                <div>
                  <strong>Google access was revoked or expired</strong>
                  <span>Uploads wait and the queue is kept. Sign in again to continue.</span>
                </div>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  data-testid="banner-signin"
                  disabled={actionBusy !== null}
                  onClick={signInAgain}
                >
                  {actionBusy === 'signin' ? <Spinner size={14} /> : <Cloud size={14} />} Sign in again
                </button>
              </div>
            )}
            {snapshot.issues.destinationFull && (
              <div className="banner banner--danger" data-testid="banner-full">
                <AlertTriangle size={19} />
                <div>
                  <strong>Your backup destination is full</strong>
                  <span>
                    Uploads stopped and the queue is kept. ElfSync never deletes history early to
                    make room — free space in Drive, then use Back up now.
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={actionBusy !== null}
                  onClick={backupNow}
                >
                  <RefreshCw size={14} /> Try again
                </button>
              </div>
            )}
            {snapshot.issues.rootIssue && (
              <div className="banner banner--danger" data-testid="banner-root">
                <AlertTriangle size={19} />
                <div>
                  <strong>
                    {snapshot.issues.rootIssue === 'trashed'
                      ? `The “${snapshot.folderName}” folder is in the Drive trash`
                      : `The “${snapshot.folderName}” folder is missing from Drive`}
                  </strong>
                  <span>
                    {snapshot.issues.rootIssue === 'trashed'
                      ? 'Uploads stopped. Recover the folder from trash, or rebuild it from local files.'
                      : 'Uploads stopped. Rebuild the folder from your local files to keep protecting changes.'}
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  data-testid="banner-root-action"
                  disabled={actionBusy !== null}
                  onClick={recoverRoot}
                >
                  {actionBusy === 'root' ? (
                    <Spinner size={14} />
                  ) : snapshot.issues.rootIssue === 'trashed' ? (
                    <RotateCcw size={14} />
                  ) : (
                    <Wrench size={14} />
                  )}
                  {snapshot.issues.rootIssue === 'trashed' ? 'Recover from trash' : 'Rebuild from local files'}
                </button>
              </div>
            )}
            {!auth.signedIn && snapshot.configured && (googleConfigured || testMode) && (
              <div className="banner banner--warn" data-testid="banner-signed-out">
                <CloudOff size={19} />
                <div>
                  <strong>Google Drive is disconnected</strong>
                  <span>Queued changes stay on this computer until you connect again.</span>
                </div>
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  disabled={actionBusy !== null}
                  onClick={signInAgain}
                >
                  <Cloud size={14} /> Connect Google Drive
                </button>
              </div>
            )}
          </div>

          {tab === 'files' &&
            (selectedItem && selectedItemId ? (
              <ItemDetailView
                snapshot={snapshot}
                itemId={selectedItemId}
                onBack={() => setSelectedItemId(null)}
                showToast={showToast}
                onOpenConflicts={() => selectTab('conflicts')}
                refreshSnapshot={refreshSnapshot}
              />
            ) : (
              <FilesView
                snapshot={snapshot}
                onOpenItem={(itemId) => setSelectedItemId(itemId)}
                showToast={showToast}
                refreshSnapshot={refreshSnapshot}
              />
            ))}

          {tab === 'conflicts' && (
            <>
              <header className="view-header view-header--compact">
                <div>
                  <span className="eyebrow">Sync mode</span>
                  <h1>Conflicts</h1>
                  <p>Files that need a decision, with a side-by-side merge view when lines collide.</p>
                </div>
              </header>
              <ConflictsView
                snapshot={snapshot}
                showToast={showToast}
                refreshSnapshot={refreshSnapshot}
              />
            </>
          )}

          {tab === 'restore' && (
            <RestoreView
              snapshot={snapshot}
              homeInfo={homeInfo}
              showToast={showToast}
              refreshSnapshot={refreshSnapshot}
            />
          )}

          {tab === 'activity' && <ActivityView snapshot={snapshot} />}

          {tab === 'settings' && (
            <SettingsView
              snapshot={snapshot}
              auth={auth}
              appInfo={appInfo}
              googleConfigured={googleConfigured}
              testMode={testMode}
              showToast={showToast}
              refreshSnapshot={refreshSnapshot}
              onAuthChange={onAuthChange}
            />
          )}
        </div>
      </main>
    </div>
  );
}
