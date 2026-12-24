import { AlertTriangle, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { EngineSnapshot } from '../../../../packages/engine/src/types';
import type { AppBootstrap, AuthStatus } from '../shared/api';
import { errorText, invoke } from './api';
import { faviconUrl } from './assets';
import { LockScreen } from './components/LockScreen';
import { MainShell, type MainTab } from './components/MainShell';
import { SetupWizard } from './components/SetupWizard';
import { ToastStack, type ToastItem } from './components/ui';

let toastCounter = 0;

export function App(): ReactNode {
  const [boot, setBoot] = useState<AppBootstrap | null>(null);
  const [snapshot, setSnapshot] = useState<EngineSnapshot | null>(null);
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [initialTab, setInitialTab] = useState<MainTab>('files');
  const [wizardPending, setWizardPending] = useState(false);
  const [fatal, setFatal] = useState<string | null>(null);
  const dismissTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const dismissToast = useCallback((id: string): void => {
    const timer = dismissTimers.current.get(id);
    if (timer) clearTimeout(timer);
    dismissTimers.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const showToast = useCallback(
    (toast: Omit<ToastItem, 'id'>): void => {
      toastCounter += 1;
      const id = `toast-${Date.now()}-${toastCounter}`;
      setToasts((current) => [...current.slice(-4), { ...toast, id }]);
      const timer = setTimeout(() => dismissToast(id), 6500);
      dismissTimers.current.set(id, timer);
    },
    [dismissToast],
  );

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
          event.data.kind === 'destination_full'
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
        <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>
          Try again
        </button>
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
      <ToastStack
        toasts={toasts}
        onDismiss={(id) => {
          dismissToast(id);
        }}
      />
    </>
  );
}
