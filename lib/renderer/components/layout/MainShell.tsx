import { Cloud } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { AuthStatus, AppInfo } from '../../../common/api';
import type { EngineSnapshot } from '../../../common/engine/types';
import { errorText, invoke } from '../../api';
import { ActivityView } from '../../views/ActivityView';
import { ConflictsView } from '../../views/ConflictsView';
import { FilesView } from '../../views/FilesView';
import { ItemDetailView } from '../../views/ItemDetailView';
import { RestoreView } from '../../views/RestoreView';
import { SettingsView } from '../../views/SettingsView';
import { GlobalBanners } from '../domain/GlobalBanners';
import type { ToastItem } from '../feedback/ToastStack';
import { Sidebar } from '../navigation/Sidebar';
import type { MainTab } from '../navigation/SidebarNav';
import { ViewHeader } from './ViewHeader';

export type { MainTab };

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
      <Sidebar
        snapshot={snapshot}
        tab={tab}
        actionBusy={actionBusy}
        onSelectTab={selectTab}
        onBackupNow={backupNow}
        onTogglePause={togglePause}
      />

      <main className="main-area">
        <div className="main-scroll">
          {header && (
            <ViewHeader
              eyebrow={header.eyebrow}
              title={header.title}
              description={header.description}
              aside={
                !snapshot.issues.authLost && auth.signedIn ? (
                  <span className="destination-chip">
                    <Cloud size={15} />
                    {auth.account.email ?? auth.account.name ?? 'Google Drive'}
                    <span className="destination-chip__dot" />
                  </span>
                ) : null
              }
            />
          )}

          <GlobalBanners
            snapshot={snapshot}
            auth={auth}
            googleConfigured={googleConfigured}
            testMode={testMode}
            actionBusy={actionBusy}
            onBackupNow={backupNow}
            onTogglePause={togglePause}
            onSignInAgain={signInAgain}
            onRecoverRoot={recoverRoot}
            onResumeFromDiskFull={resumeFromDiskFull}
          />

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
              <ViewHeader
                compact
                eyebrow="Sync mode"
                title="Conflicts"
                description="Files that need a decision, with a side-by-side merge view when lines collide."
              />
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
