import {
  ArrowLeft,
  ArrowRight,
  Check,
  Cloud,
  FileText,
  Folder,
  FolderLock,
  KeyRound,
  Lock,
  Printer,
  Save,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { EngineSnapshot, ItemView } from '../../../../../packages/engine/src/types';
import {
  evaluatePasswordRules,
  passwordRuleSummary,
} from '../../../../../packages/engine/src/password-rules';
import type { VaultDocument } from '../../../../../packages/engine/src/vault';
import type { AuthStatus } from '../../shared/api';
import { errorText, invoke } from '../api';
import { basename } from '../format';
import {
  BrandMark,
  FieldError,
  ProcessingFilesList,
  ProgressDots,
  Spinner,
  StatusBadge,
  type ToastItem,
} from './ui';

interface SetupWizardProps {
  snapshot: EngineSnapshot | null;
  auth: AuthStatus;
  googleConfigured: boolean;
  testMode: boolean;
  initialFolderName: string;
  sourceUrl: string;
  onAuthChange: (auth: AuthStatus) => void;
  onFlowStart: () => void;
  onEnterApp: (tab: 'files' | 'restore') => Promise<void> | void;
  showToast: (toast: Omit<ToastItem, 'id'>) => void;
}

type Step =
  | 'welcome'
  | 'signin'
  | 'folder'
  | 'password'
  | 'recovery'
  | 'add'
  | 'find'
  | 'unlock';

const BACKUP_STEPS = ['Sign in', 'Password', 'Recovery key', 'First file'];
const RESTORE_STEPS = ['Sign in', 'Find backup', 'Unlock'];

function normalizeRecoverySuffix(value: string): string {
  return value.toUpperCase().replace(/[^0-9A-F]/g, '');
}

export function SetupWizard({
  snapshot,
  auth,
  googleConfigured,
  testMode,
  initialFolderName,
  sourceUrl,
  onAuthChange,
  onFlowStart,
  onEnterApp,
  showToast,
}: SetupWizardProps): ReactNode {
  const [mode, setMode] = useState<'backup' | 'restore' | null>(null);
  const [step, setStep] = useState<Step>('welcome');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [folderName, setFolderName] = useState(initialFolderName || 'ElfSync');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBlurred, setPasswordBlurred] = useState(false);
  const [confirmBlurred, setConfirmBlurred] = useState(false);
  const [recoveryKey, setRecoveryKey] = useState('');
  const [recoverySaved, setRecoverySaved] = useState<string | null>(null);
  const [recoveryPrinted, setRecoveryPrinted] = useState(false);
  const [recoveryAck, setRecoveryAck] = useState(false);
  const [recoverySuffix, setRecoverySuffix] = useState('');
  const [savedInProtected, setSavedInProtected] = useState(false);
  const [addedItems, setAddedItems] = useState<ItemView[]>([]);
  const [vaultDoc, setVaultDoc] = useState<VaultDocument | null>(null);
  const [unlockMode, setUnlockMode] = useState<'password' | 'recovery'>('password');
  const [unlockSecret, setUnlockSecret] = useState('');

  useEffect(() => {
    setError(null);
    setPasswordBlurred(false);
    setConfirmBlurred(false);
  }, [step]);

  const passwordRules = useMemo(() => evaluatePasswordRules(password), [password]);
  const passwordStrong = passwordRules.every((rule) => rule.met);
  const confirmError =
    (passwordBlurred || confirmBlurred) &&
    confirmPassword.length > 0 &&
    confirmPassword !== password
      ? 'The two passwords do not match.'
      : null;

  const stepIndex = useMemo(() => {
    if (!mode) return 0;
    if (mode === 'backup') {
      switch (step) {
        case 'signin':
          return 0;
        case 'folder':
        case 'password':
          return 1;
        case 'recovery':
          return 2;
        case 'add':
          return 3;
        default:
          return 0;
      }
    }
    switch (step) {
      case 'signin':
        return 0;
      case 'find':
        return 1;
      case 'unlock':
        return 2;
      default:
        return 0;
    }
  }, [mode, step]);

  const begin = (chosen: 'backup' | 'restore'): void => {
    setMode(chosen);
    setError(null);
    setStep('signin');
    onFlowStart();
    if (auth.signedIn) {
      // Already signed in from safeStorage; keep the sign-in step visible so
      // the user can confirm the account, then continue.
    }
  };

  const advanceAfterSignIn = async (): Promise<void> => {
    if (mode === 'backup') {
      setStep('password');
      return;
    }
    setStep('find');
    setBusy(true);
    setError(null);
    try {
      const doc = await invoke<VaultDocument>('loadVaultFromRemote');
      setVaultDoc(doc);
      setStep('unlock');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSignIn = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const next = await invoke<AuthStatus>('auth.signIn');
      onAuthChange(next);
      showToast({
        tone: 'success',
        title: 'Google Drive connected',
        body: next.account.email ?? next.account.name ?? 'Your backup folder is ready.',
      });
      await advanceAfterSignIn();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const createVault = async (): Promise<void> => {
    if (!passwordStrong) {
      setError(passwordRuleSummary());
      return;
    }
    if (password !== confirmPassword) {
      setConfirmBlurred(true);
      setError('The two passwords do not match.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await invoke<{ recoveryKey: string; document: VaultDocument }>('setupNewVault', {
        password,
        rootName: folderName.trim() || 'ElfSync',
        account: auth.account,
      });
      setRecoveryKey(result.recoveryKey);
      setStep('recovery');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const recoveryText = useMemo(() => {
    return [
      'ElfSync recovery key',
      '====================',
      '',
      recoveryKey,
      '',
      'Keep this key somewhere safe, outside your protected folders and outside',
      'your Google Drive backup. Anyone with this key can unlock your backup.',
      'ElfSync cannot reset your password. Losing both your password and this',
      'recovery key makes the backup permanently unreadable.',
      '',
      `Source and backup format: ${sourceUrl}`,
      '',
    ].join('\n');
  }, [recoveryKey, sourceUrl]);

  const saveRecoveryFile = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const result = await invoke<{ saved: boolean; path?: string; inProtectedFolder?: boolean }>(
        'dialog.saveRecoveryKey',
        { text: recoveryText, suggestedName: 'ElfSync-recovery-key.txt' },
      );
      if (result.saved && result.path) {
        setRecoverySaved(result.path);
        setSavedInProtected(Boolean(result.inProtectedFolder));
        showToast({
          tone: result.inProtectedFolder ? 'warn' : 'success',
          title: 'Recovery key saved',
          body: result.inProtectedFolder
            ? 'Careful: that folder is protected. Move the key somewhere outside your backup.'
            : 'Keep the file somewhere only you can reach.',
        });
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const printRecovery = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await invoke('dialog.printRecoveryKey', { text: recoveryText });
      setRecoveryPrinted(true);
      showToast({ tone: 'success', title: 'Printable recovery key opened' });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const expectedSuffix = useMemo(
    () => normalizeRecoverySuffix(recoveryKey).slice(-6),
    [recoveryKey],
  );
  const suffixMatches =
    normalizeRecoverySuffix(recoverySuffix).length === 6 &&
    normalizeRecoverySuffix(recoverySuffix) === expectedSuffix;

  const addFirst = async (kind: 'file' | 'folder'): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const chosen = await invoke<{ paths: string[] }>('dialog.choosePaths', { kind });
      if (!chosen.paths || chosen.paths.length === 0) return;
      const result = await invoke<{ item: { id: string } }>('addItem', {
        path: chosen.paths[0],
        mode: 'backup',
      });
      const view = await getItemView(result.item.id);
      if (view) setAddedItems((current) => [...current.filter((i) => i.id !== view.id), view]);
      showToast({
        tone: 'success',
        title: 'Added to ElfSync',
        body: basename(chosen.paths[0]!),
      });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const getItemView = async (itemId: string): Promise<ItemView | null> => {
    const snapshot = await invoke<{ items: ItemView[] }>('getSnapshot');
    return snapshot.items.find((item) => item.id === itemId) ?? null;
  };

  const unlockVault = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      if (unlockMode === 'password') {
        await invoke('unlockWithPassword', { password: unlockSecret });
      } else {
        await invoke('unlockWithRecoveryKey', { recoveryKey: unlockSecret });
      }
      await onEnterApp('restore');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="setup-shell">
      <aside className="setup-brand">
        <div className="setup-brand__glow setup-brand__glow--one" />
        <div className="setup-brand__glow setup-brand__glow--two" />
        <div className="setup-brand__top">
          <BrandMark />
        </div>
        <div className="setup-brand__body">
          <span className="eyebrow eyebrow--light">
            <Sparkles size={14} /> Private by design
          </span>
          <h1>
            Your files,
            <br />
            quietly kept.
          </h1>
          <p>
            ElfSync watches the files you choose and copies every change to your own Google Drive
            folder — encrypted on this computer before anything leaves it.
          </p>
          <ul className="setup-benefits">
            <li>
              <span className="setup-benefits__icon">
                <ShieldCheck size={18} />
              </span>
              <div>
                <strong>Encrypted before upload</strong>
                <span>Google sees file names, never your file contents.</span>
              </div>
            </li>
            <li>
              <span className="setup-benefits__icon">
                <Cloud size={18} />
              </span>
              <div>
                <strong>Only its own Drive folder</strong>
                <span>ElfSync can only use the backup folder it creates — never the rest of your Drive.</span>
              </div>
            </li>
            <li>
              <span className="setup-benefits__icon">
                <KeyRound size={18} />
              </span>
              <div>
                <strong>You hold the only key</strong>
                <span>No password reset by email. Your recovery key is yours alone.</span>
              </div>
            </li>
          </ul>
        </div>
        <div className="setup-brand__foot">
          <span>Open source · AGPL-3.0-only</span>
          <button
            type="button"
            className="link-btn link-btn--light"
            onClick={() => void invoke('app.openExternal', { url: sourceUrl }).catch(() => undefined)}
          >
            View source code
          </button>
        </div>
      </aside>

      <main className="setup-panel">
        <div className="setup-panel__inner">
          {mode && (
            <div className="setup-progress">
              <ProgressDots
                steps={mode === 'backup' ? BACKUP_STEPS : RESTORE_STEPS}
                current={stepIndex}
              />
            </div>
          )}

          {step === 'welcome' && (
            <section className="setup-card setup-card--welcome" data-testid="setup-welcome">
              <span className="eyebrow">Welcome to ElfSync</span>
              <h2>A safer home for the files that matter.</h2>
              <p className="lede">
                Start a fresh encrypted backup, or bring back files from an existing ElfSync folder
                in Google Drive.
              </p>
              <div className="choice-grid">
                <button
                  type="button"
                  className="choice-card"
                  data-testid="start-new-backup"
                  onClick={() => begin('backup')}
                >
                  <span className="choice-card__icon choice-card__icon--teal">
                    <FolderLock size={26} />
                  </span>
                  <span className="choice-card__copy">
                    <strong>Start a new backup</strong>
                    <span>Choose files and folders to protect. Encrypted and copied to Drive within seconds.</span>
                  </span>
                  <span className="choice-card__arrow">
                    <ArrowRight size={18} />
                  </span>
                </button>
                <button
                  type="button"
                  className="choice-card"
                  data-testid="restore-existing"
                  onClick={() => begin('restore')}
                >
                  <span className="choice-card__icon choice-card__icon--mint">
                    <Cloud size={26} />
                  </span>
                  <span className="choice-card__copy">
                    <strong>Restore an existing one</strong>
                    <span>Sign in to the same Google account, enter one password, and get your files back.</span>
                  </span>
                  <span className="choice-card__arrow">
                    <ArrowRight size={18} />
                  </span>
                </button>
              </div>
              <div className="setup-note">
                <Lock size={15} />
                <span>
                  Your encryption password is never sent to Google or ElfSync. Nobody can reset it.
                </span>
              </div>
            </section>
          )}

          {step === 'signin' && (
            <section className="setup-card" data-testid="signin-step">
              <span className="eyebrow">Step 1 · Google Drive</span>
              <h2>Connect Google Drive</h2>
              <p className="lede">
                Click below to connect Google Drive. A browser window opens so you can sign in
                safely; when you’re done, ElfSync continues automatically.
              </p>
              {testMode && (
                <div className="callout callout--mint">
                  <Sparkles size={17} />
                  <div>
                    <strong>Local test destination is active</strong>
                    <span>This build is running with the fake Drive test double, so sign-in completes instantly.</span>
                  </div>
                </div>
              )}
              {!googleConfigured && !testMode ? (
                <div className="callout callout--warn">
                  <KeyRound size={18} />
                  <div>
                    <strong>Google Drive isn’t available in this build</strong>
                    <span>
                      If you installed ElfSync from someone else, ask them for a build with Google
                      Drive enabled. If you built it yourself, see README.md → Google setup.
                    </span>
                  </div>
                </div>
              ) : auth.signedIn ? (
                <div className="account-card" data-testid="signed-in-account">
                  <span className="account-card__avatar">
                    <Check size={20} />
                  </span>
                  <div>
                    <strong>{auth.account.name ?? 'Google Drive connected'}</strong>
                    <span>{auth.account.email ?? 'Backup destination is ready'}</span>
                  </div>
                  <span className="pill pill--mint">Connected</span>
                </div>
              ) : (
                <button
                  type="button"
                  className="btn btn--primary btn--lg btn--full"
                  data-testid="sign-in-button"
                  disabled={busy || (!googleConfigured && !testMode)}
                  onClick={() => void handleSignIn()}
                >
                  {busy ? <Spinner size={17} /> : <Cloud size={18} />}
                  {busy ? 'Waiting for Google sign-in…' : 'Connect Google Drive'}
                </button>
              )}
              <FieldError>{error}</FieldError>
              {auth.signedIn && (
                <button
                  type="button"
                  className="btn btn--primary btn--lg btn--full"
                  data-testid="signin-continue"
                  disabled={busy}
                  onClick={() => void advanceAfterSignIn()}
                >
                  {busy ? <Spinner size={17} /> : <ArrowRight size={18} />}
                  {mode === 'backup' ? 'Continue' : 'Find my backup'}
                </button>
              )}
              <div className="setup-card__back">
                <button type="button" className="link-btn" onClick={() => setStep('welcome')}>
                  <ArrowLeft size={15} /> Back
                </button>
              </div>
            </section>
          )}

          {step === 'folder' && (
            <section className="setup-card" data-testid="folder-step">
              <span className="eyebrow">Optional · Drive folder</span>
              <h2>Name your backup folder</h2>
              <p className="lede">
                Your encrypted backup lives in its own folder in Google Drive. ElfSync can only use
                this folder. Most people can keep the name ElfSync.
              </p>
              <label className="field">
                <span className="field__label">Folder name in Google Drive</span>
                <div className="input-with-prefix">
                  <span className="input-with-prefix__prefix">
                    <Folder size={16} /> Google Drive /
                  </span>
                  <input
                    data-testid="folder-name"
                    value={folderName}
                    maxLength={60}
                    onChange={(event) => setFolderName(event.target.value)}
                    placeholder="ElfSync"
                    autoFocus
                  />
                </div>
                <span className="field__hint">
                  File and folder names are readable in Drive. Do not put secrets in file or folder names.
                </span>
              </label>
              <FieldError>{error}</FieldError>
              <button
                type="button"
                className="btn btn--primary btn--lg btn--full"
                data-testid="folder-continue"
                disabled={!folderName.trim()}
                onClick={() => setStep('password')}
              >
                Use this folder <ArrowRight size={17} />
              </button>
              <div className="setup-card__back">
                <button type="button" className="link-btn" onClick={() => setStep('password')}>
                  <ArrowLeft size={15} /> Back
                </button>
              </div>
            </section>
          )}

          {step === 'password' && (
            <section className="setup-card" data-testid="password-step">
              <span className="eyebrow">Step 2 · Encryption password</span>
              <h2>Set your encryption password</h2>
              <p className="lede">
                This password unlocks your files. ElfSync never stores or sends it, and nobody can
                reset it for you.
              </p>
              <div className="setup-folder-choice" data-testid="chosen-folder">
                <span>
                  <Folder size={15} /> Google Drive folder: <strong>{folderName.trim() || 'ElfSync'}</strong>
                </span>
                <button
                  type="button"
                  className="link-btn"
                  data-testid="change-folder"
                  onClick={() => setStep('folder')}
                >
                  Change
                </button>
              </div>
              <label className="field">
                <span className="field__label">Password</span>
                <input
                  type="password"
                  data-testid="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  onBlur={() => setPasswordBlurred(true)}
                  placeholder="12+ characters with a capital, number and symbol"
                  autoFocus
                />
                <span className="field__hint">
                  {password.length === 0
                    ? 'A few unrelated words plus a number and symbol make a strong, memorable password.'
                    : `${password.length} character${password.length === 1 ? '' : 's'}`}
                </span>
                <ul className="password-rules" data-testid="password-rules">
                  {passwordRules.map((rule) => (
                    <li
                      key={rule.id}
                      className={`password-rule${rule.met ? ' password-rule--met' : ''}`}
                      data-testid={`password-rule-${rule.id}`}
                      data-met={rule.met ? 'true' : 'false'}
                    >
                      <span className="password-rule__icon">
                        <Check size={11} />
                      </span>
                      {rule.label}
                    </li>
                  ))}
                </ul>
              </label>
              <label className="field">
                <span className="field__label">Confirm password</span>
                <input
                  type="password"
                  data-testid="password-confirm"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  onBlur={() => setConfirmBlurred(true)}
                  className={
                    confirmError
                      ? 'input--invalid'
                      : confirmPassword && password === confirmPassword
                        ? 'input--valid'
                        : ''
                  }
                  placeholder="Type it once more"
                />
                {confirmError && (
                  <div className="field-error" data-testid="password-confirm-error">
                    {confirmError}
                  </div>
                )}
              </label>
              <div className="callout callout--warn">
                <KeyRound size={18} />
                <div>
                  <strong>Nobody can reset this password</strong>
                  <span>
                    If you forget it, only your recovery key can unlock the backup. In the next
                    step you will save that key somewhere safe.
                  </span>
                </div>
              </div>
              <FieldError>{error}</FieldError>
              <button
                type="button"
                className="btn btn--primary btn--lg btn--full"
                data-testid="create-vault"
                disabled={busy || !passwordStrong || confirmPassword.length === 0 || password !== confirmPassword}
                onClick={() => void createVault()}
              >
                {busy ? <Spinner size={17} /> : <Lock size={17} />}
                {busy ? 'Creating your encrypted vault…' : 'Create my vault'}
              </button>
              <div className="setup-card__back">
                <button type="button" className="link-btn" onClick={() => setStep('signin')}>
                  <ArrowLeft size={15} /> Back
                </button>
              </div>
            </section>
          )}

          {step === 'recovery' && (
            <section className="setup-card setup-card--recovery" data-testid="recovery-step">
              <span className="eyebrow">Step 3 · Recovery key</span>
              <h2>Save your recovery key</h2>
              <p className="lede">
                This key is the only other way to unlock your backup. ElfSync never emails or
                uploads it.
              </p>
              <div className="recovery-key" data-testid="recovery-key">
                {recoveryKey.split('-').map((group, index) => (
                  <span key={`${group}-${index}`}>{group}</span>
                ))}
              </div>
              <div className="recovery-actions">
                <button
                  type="button"
                  className="btn btn--secondary"
                  data-testid="save-recovery"
                  disabled={busy}
                  onClick={() => void saveRecoveryFile()}
                >
                  <Save size={17} /> Save as file
                </button>
                <button
                  type="button"
                  className="btn btn--secondary"
                  data-testid="print-recovery"
                  disabled={busy}
                  onClick={() => void printRecovery()}
                >
                  <Printer size={17} /> Print
                </button>
              </div>
              {(recoverySaved || recoveryPrinted) && (
                <div className={`callout ${savedInProtected ? 'callout--danger' : 'callout--mint'}`}>
                  <Check size={18} />
                  <div>
                    <strong>{savedInProtected ? 'Move that file somewhere safer' : 'Looks good'}</strong>
                    <span>
                      {recoverySaved ? `Saved to ${recoverySaved}. ` : ''}
                      {recoveryPrinted ? 'Printable page opened. ' : ''}
                      Keep it outside your protected folders and outside Google Drive.
                    </span>
                  </div>
                </div>
              )}
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  data-testid="recovery-ack"
                  checked={recoveryAck}
                  onChange={(event) => setRecoveryAck(event.target.checked)}
                />
                <span>I saved my recovery key somewhere outside my backup.</span>
              </label>
              <label className="field">
                <span className="field__label">Retype the last 6 characters of the key</span>
                <input
                  data-testid="recovery-suffix"
                  value={recoverySuffix}
                  onChange={(event) => setRecoverySuffix(event.target.value)}
                  maxLength={12}
                  placeholder="Last 6 letters and numbers"
                  className={recoverySuffix ? (suffixMatches ? 'input--valid' : 'input--invalid') : ''}
                />
              </label>
              <FieldError>{error}</FieldError>
              <button
                type="button"
                className="btn btn--primary btn--lg btn--full"
                data-testid="recovery-continue"
                disabled={!recoveryAck || !suffixMatches}
                onClick={() => setStep('add')}
              >
                Continue <ArrowRight size={17} />
              </button>
            </section>
          )}

          {step === 'add' && (
            <section className="setup-card" data-testid="add-step">
              <span className="eyebrow">Step 4 · First protected item</span>
              <h2>Add your first file or folder</h2>
              <p className="lede">
                Folders include their subfolders. Junk folders like <code>node_modules</code> and{' '}
                <code>.git</code> are skipped by default; your project’s own <code>.gitignore</code>{' '}
                is never read.
              </p>
              <div className="add-first-grid">
                <button
                  type="button"
                  className="drop-choice"
                  data-testid="add-file"
                  disabled={busy}
                  onClick={() => void addFirst('file')}
                >
                  <FileText size={24} />
                  <strong>Add a file</strong>
                  <span>Protect one document or config file</span>
                </button>
                <button
                  type="button"
                  className="drop-choice"
                  data-testid="add-folder"
                  disabled={busy}
                  onClick={() => void addFirst('folder')}
                >
                  <Folder size={24} />
                  <strong>Add a folder</strong>
                  <span>Include subfolders with ignore rules</span>
                </button>
              </div>
              {busy && (
                <div className="inline-loading">
                  <Spinner size={16} /> Adding and preparing your encrypted backup…
                </div>
              )}
              <ProcessingFilesList
                files={snapshot?.processingFiles ?? []}
                title="Files being processed"
              />
              {addedItems.length > 0 && (
                <div className="added-list">
                  {addedItems.map((item) => (
                    <div key={item.id} className="added-row">
                      <span className={`item-icon item-icon--${item.type}`}>
                        {item.type === 'folder' ? <Folder size={18} /> : <FileText size={18} />}
                      </span>
                      <div className="added-row__copy">
                        <strong>{item.name}</strong>
                        <span>{item.path}</span>
                      </div>
                      <StatusBadge status={item.status} />
                    </div>
                  ))}
                </div>
              )}
              <FieldError>{error}</FieldError>
              <button
                type="button"
                className="btn btn--primary btn--lg btn--full"
                data-testid="finish-setup"
                disabled={addedItems.length === 0 || busy}
                onClick={() => void onEnterApp('files')}
              >
                Finish setup <ArrowRight size={17} />
              </button>
              <div className="setup-card__back">
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => void onEnterApp('files')}
                  disabled={addedItems.length === 0}
                >
                  I’ll add files later
                </button>
              </div>
            </section>
          )}

          {step === 'find' && (
            <section className="setup-card" data-testid="find-step">
              <span className="eyebrow">Step 2 · Find your backup</span>
              <h2>Looking for your backup in Google Drive…</h2>
              <p className="lede">
                ElfSync is checking the account you just connected for your existing backup.
              </p>
              {busy ? (
                <div className="big-loading">
                  <Spinner size={28} />
                  <span>Checking Google Drive…</span>
                </div>
              ) : (
                <>
                  <FieldError>{error}</FieldError>
                  <button
                    type="button"
                    className="btn btn--primary btn--lg btn--full"
                    onClick={() => void advanceAfterSignIn()}
                  >
                    Try again <ArrowRight size={17} />
                  </button>
                </>
              )}
              <div className="setup-card__back">
                <button type="button" className="link-btn" onClick={() => setStep('signin')}>
                  <ArrowLeft size={15} /> Back
                </button>
              </div>
            </section>
          )}

          {step === 'unlock' && (
            <section className="setup-card" data-testid="restore-unlock-step">
              <span className="eyebrow">Step 3 · Unlock your backup</span>
              <h2>Enter your password or recovery key</h2>
              <p className="lede">
                Found your ElfSync backup from {vaultDoc ? new Date(vaultDoc.createdAt).toLocaleDateString() : 'Drive'}.
                Nothing can be decrypted without this secret.
              </p>
              <div className="segmented">
                <button
                  type="button"
                  className={unlockMode === 'password' ? 'segmented__item segmented__item--active' : 'segmented__item'}
                  onClick={() => {
                    setUnlockMode('password');
                    setUnlockSecret('');
                  }}
                >
                  Password
                </button>
                <button
                  type="button"
                  className={unlockMode === 'recovery' ? 'segmented__item segmented__item--active' : 'segmented__item'}
                  onClick={() => {
                    setUnlockMode('recovery');
                    setUnlockSecret('');
                  }}
                >
                  Recovery key
                </button>
              </div>
              <label className="field">
                <span className="field__label">
                  {unlockMode === 'password' ? 'Encryption password' : 'Recovery key'}
                </span>
                <input
                  type={unlockMode === 'password' ? 'password' : 'text'}
                  data-testid="restore-unlock-input"
                  value={unlockSecret}
                  onChange={(event) => setUnlockSecret(event.target.value)}
                  placeholder={
                    unlockMode === 'password'
                      ? 'Your 12+ character password'
                      : 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX'
                  }
                  autoFocus
                />
              </label>
              <div className="callout callout--mint">
                <ShieldCheck size={18} />
                <div>
                  <strong>Wrong secrets write nothing</strong>
                  <span>ElfSync refuses to touch your backup if the password or recovery key is wrong.</span>
                </div>
              </div>
              <FieldError>{error}</FieldError>
              <button
                type="button"
                className="btn btn--primary btn--lg btn--full"
                data-testid="restore-unlock-button"
                disabled={busy || unlockSecret.trim().length === 0}
                onClick={() => void unlockVault()}
              >
                {busy ? <Spinner size={17} /> : <Lock size={17} />}
                Unlock & browse files
              </button>
              <div className="setup-card__back">
                <button type="button" className="link-btn" onClick={() => setStep('signin')}>
                  <ArrowLeft size={15} /> Back
                </button>
              </div>
            </section>
          )}
        </div>
      </main>
    </div>
  );
}
