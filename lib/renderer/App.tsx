import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { EngineSnapshot } from '../common/engine/types';
import type { AppBootstrap, AuthStatus } from '../common/api';
import { errorText, invoke } from './api';
import { faviconUrl } from './assets';
import { ToastStack } from './components/feedback';
import { Button } from './components/forms';
import { MainShell, type MainTab } from './components/layout';
import { useToasts } from './hooks/useToasts';
import { LockScreen } from './views/LockScreen';
import { SetupWizard } from './views/SetupWizard';

export function App(): ReactNode {
  const [boot, setBoot] = useState<AppBootstrap | null>(null);
  const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [initialTab, setInitialTab] = useState<MainTab>('files');
  const [wizardPending, setWizardPending] = useState(false);
  const [fatal, setFatal] = useState<string | null>(null);
  const { toasts, showToast, dismissToast } = useToasts();

  const refreshSnapshot = useCallback(async (): Promise<void> => {
    const next = await invoke<EngineSnapshot>('getSnapshot');
    setSnapshot(next);
  }, []);

  const refreshAuth = useCallback(async (): Promise<void> => {
    const next = await invoke<AuthStatus>('auth.status');
    setAuth(next);
  }, []);

  useEffect(() => {
    let mounted = true;
    const off = window.elfsync.onEvent((event) => {
      if (!mounted) return;
      if (event.type === 'snapshot') {
        setSnapshot(event.data);
      } else if (event.type === 'notify') {
        const tone =
          event.data.kind === 'auth_lost' ||
          event.data.kind === 'root_issue' ||
          event.data.kind === 'disk_full' ||
          event.data.kind === 'destination_full' ||
          event.data.kind === 'context_menu'
            ? 'error'
            : event.data.kind === 'conflict' ||
                event.data.kind === 'mass_change' ||
                event.data.kind === 'locked_file' ||
                event.data.kind === 'stale_backup' ||
                event.data.kind === 'restore_check'
              ? 'warn'
              : 'info';
        showToast({ title: event.data.title, body: event.data.body, tone });
      }
    });
    invoke<AppBootstrap>('app.getBootstrap')
      .then((bootstrap) => {
        if (!mounted) return;
        setBoot(bootstrap);
        setSnapshot(bootstrap.snapshot);
        setAuth(bootstrap.auth);
      })
      .catch((err) => {
        if (mounted) setFatal(errorText(err));
      });
    return () => {
      mounted = false;
      off();
    };
  }, [showToast]);

  const enterApp = useCallback(
    async (tab: 'files' | 'restore'): Promise<void> => {
      setInitialTab(tab);
      await refreshSnapshot();
      await refreshAuth();
      setWizardPending(false);
    },
    [refreshAuth, refreshSnapshot],
  );

  const handleUnlocked = useCallback(async (): Promise<void> => {
    await refreshSnapshot();
    await refreshAuth();
  }, [refreshAuth, refreshSnapshot]);

  let content: ReactNode;
  if (fatal) {
    content = (
      <div className="fatal-screen">
        <span className="fatal-screen__icon">
          <AlertTriangle size={28} />
        </span>
        <h1>ElfSync could not open</h1>
        <p>{fatal}</p>
        <Button onClick={() => window.location.reload()}>Try again</Button>
      </div>
    );
  } else if (!boot || !snapshot || !auth) {
    content = (
      <div className="loading-screen" data-testid="loading-screen">
        <div className="loading-screen__mark">
          <img src={faviconUrl} alt="" draggable={false} />
        </div>
        <div className="loading-screen__copy">
          <strong>ElfSync</strong>
          <span>
            <ShieldCheck size={14} /> Opening your quiet vault…
          </span>
        </div>
      </div>
    );
  } else if (snapshot.configured && snapshot.unlocked && !wizardPending) {
    content = (
      <MainShell
        key={`${initialTab}-${snapshot.vault?.vaultId ?? 'vault'}`}
        snapshot={snapshot}
        auth={auth}
        appInfo={boot.appInfo}
        googleConfigured={boot.googleConfigured}
        testMode={boot.testMode}
        homeInfo={boot.homeInfo}
        initialTab={initialTab}
        onAuthChange={setAuth}
        showToast={showToast}
        refreshSnapshot={refreshSnapshot}
      />
    );
  } else if (snapshot.configured && !snapshot.unlocked && !wizardPending) {
    content = <LockScreen sourceUrl={boot.appInfo.sourceUrl} onUnlocked={handleUnlocked} />;
  } else {
    content = (
      <SetupWizard
        snapshot={snapshot}
        auth={auth}
        googleConfigured={boot.googleConfigured}
        testMode={boot.testMode}
        initialFolderName={snapshot.folderName || 'ElfSync'}
        sourceUrl={boot.appInfo.sourceUrl}
        onAuthChange={setAuth}
        onFlowStart={() => setWizardPending(true)}
        onEnterApp={enterApp}
        showToast={showToast}
      />
    );
  }

  return (
    <>
      {content}
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
