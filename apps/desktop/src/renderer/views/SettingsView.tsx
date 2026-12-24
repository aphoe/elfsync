import {
  Bell,
  Check,
  Cloud,
  Database,
  ExternalLink,
  HardDrive,
  KeyRound,
  Lock,
  LogOut,
  Monitor,
  Printer,
  RefreshCw,
  Save,
  ShieldCheck,
  SlidersHorizontal,
  TriangleAlert,
  UserRound,
} from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { EngineSnapshot, Settings } from '../../../../../packages/engine/src/types';
import {
  isPasswordStrong,
  passwordRuleSummary,
} from '../../../../../packages/engine/src/password-rules';
import type { AppInfo, AuthStatus } from '../../shared/api';
import { errorText, invoke } from '../api';
import { BrandMark, FieldError, Modal, Spinner, Toggle, type ToastItem } from '../components/ui';

interface SettingsViewProps {
  snapshot: EngineSnapshot;
  auth: AuthStatus;
  appInfo: AppInfo;
  googleConfigured: boolean;
  testMode: boolean;
  showToast: (toast: Omit<ToastItem, 'id'>) => void;
  refreshSnapshot: () => Promise<void>;
  onAuthChange: (auth: AuthStatus) => void;
}

type NumericKey = 'maxFileSizeMb' | 'versionsToKeep' | 'keepDeletedDays' | 'notifyAfterHours';

interface SettingsForm {
  startWithWindows: boolean;
  keepRunningInTray: boolean;
  rememberPassword: boolean;
  askPasswordOnStart: boolean;
  maxFileSizeMb: number;
  versionsToKeep: number;
  keepDeletedDays: number;
  notifyAfterHours: number;
  monthlyRestoreCheck: boolean;
}

function formFromSettings(settings: Settings): SettingsForm {
  return {
    startWithWindows: settings.startWithWindows,
    keepRunningInTray: settings.keepRunningInTray,
    rememberPassword: settings.rememberPassword,
    askPasswordOnStart: settings.askPasswordOnStart,
    maxFileSizeMb: Math.round((settings.maxFileSizeBytes / (1024 * 1024)) * 10) / 10,
    versionsToKeep: settings.versionsToKeep,
    keepDeletedDays: settings.keepDeletedDays,
    notifyAfterHours: settings.notifyAfterHours,
    monthlyRestoreCheck: settings.monthlyRestoreCheck,
  };
}

export function SettingsView({
  snapshot,
  auth,
  appInfo,
  googleConfigured,
  testMode,
  showToast,
  refreshSnapshot,
  onAuthChange,
}: SettingsViewProps): ReactNode {
  const [form, setForm] = useState<SettingsForm>(() => formFromSettings(snapshot.settings));
  const [saving, setSaving] = useState(false);
  const [savedPulse, setSavedPulse] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const [replaceCurrent, setReplaceCurrent] = useState('');
  const [replaceNew, setReplaceNew] = useState('');
  const [replaceConfirm, setReplaceConfirm] = useState('');
  const [replaceBusy, setReplaceBusy] = useState(false);
  const [replaceError, setReplaceError] = useState<string | null>(null);
  const [newRecoveryKey, setNewRecoveryKey] = useState<string | null>(null);
  const [newRecoverySaved, setNewRecoverySaved] = useState(false);
  const [newRecoveryAck, setNewRecoveryAck] = useState(false);
  const [newRecoverySuffix, setNewRecoverySuffix] = useState('');

  const [checkBusy, setCheckBusy] = useState(false);

  useEffect(() => {
    setForm(formFromSettings(snapshot.settings));
  }, [snapshot.settings]);

  const dirty = useMemo(
    () => JSON.stringify(form) !== JSON.stringify(formFromSettings(snapshot.settings)),
    [form, snapshot.settings],
  );

  const setField = <K extends keyof SettingsForm>(key: K, value: SettingsForm[K]): void => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const setNumber = (key: NumericKey, value: string): void => {
    const parsed = Number(value);
    setForm((current) => ({ ...current, [key]: Number.isFinite(parsed) ? parsed : 0 }));
  };

  const saveSettings = async (): Promise<void> => {
    setSaving(true);
    try {
      const payload: Partial<Settings> = {
        startWithWindows: form.startWithWindows,
        keepRunningInTray: form.keepRunningInTray,
        rememberPassword: form.rememberPassword,
        askPasswordOnStart: form.askPasswordOnStart,
        maxFileSizeBytes: Math.round(
          Math.min(100, Math.max(1, form.maxFileSizeMb)) * 1024 * 1024,
        ),
        versionsToKeep: Math.max(1, Math.round(form.versionsToKeep)),
        keepDeletedDays: Math.max(1, Math.round(form.keepDeletedDays)),
        notifyAfterHours: Math.max(1, Math.round(form.notifyAfterHours)),
        monthlyRestoreCheck: form.monthlyRestoreCheck,
      };
      await invoke('updateSettings', payload);
      await refreshSnapshot();
      setSavedPulse(true);
      setTimeout(() => setSavedPulse(false), 2200);
      showToast({ tone: 'success', title: 'Settings saved' });
    } catch (err) {
      showToast({ tone: 'error', title: 'Could not save settings', body: errorText(err) });
    } finally {
      setSaving(false);
    }
  };

  const signOut = async (): Promise<void> => {
    setAuthBusy(true);
    try {
      const next = await invoke<AuthStatus>('auth.signOut');
      onAuthChange(next);
      showToast({
        tone: 'info',
        title: 'Signed out of Google',
        body: 'Queued changes stay on this computer. Connect again to resume uploads.',
      });
    } catch (err) {
      showToast({ tone: 'error', title: 'Could not sign out', body: errorText(err) });
    } finally {
      setAuthBusy(false);
    }
  };

  const connectGoogle = async (): Promise<void> => {
    setAuthBusy(true);
    try {
      const next = await invoke<AuthStatus>('auth.signIn');
      onAuthChange(next);
      showToast({
        tone: 'success',
        title: 'Google Drive connected',
        body: next.account.email ?? next.account.name ?? 'Your backup folder is ready.',
      });
    } catch (err) {
      showToast({ tone: 'error', title: 'Could not connect Google Drive', body: errorText(err) });
    } finally {
      setAuthBusy(false);
    }
  };

  const changePassword = async (): Promise<void> => {
    setPasswordError(null);
    if (!isPasswordStrong(newPassword)) {
      setPasswordError(passwordRuleSummary());
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPasswordError('The new passwords do not match.');
      return;
    }
    setPasswordBusy(true);
    try {
      const valid = await invoke<boolean>('verifyPassword', { password: currentPassword });
      if (!valid) {
        setPasswordError('Your current password is not correct.');
        return;
      }
      await invoke('changePassword', { newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      showToast({
        tone: 'success',
        title: 'Password changed',
        body: 'Your vault was re-locked with the new password. Files were not re-uploaded.',
      });
      await refreshSnapshot();
    } catch (err) {
      setPasswordError(errorText(err));
    } finally {
      setPasswordBusy(false);
    }
  };

  const replaceVaultKey = async (): Promise<void> => {
    setReplaceError(null);
    if (!isPasswordStrong(replaceNew)) {
      setReplaceError(passwordRuleSummary());
      return;
    }
    if (replaceNew !== replaceConfirm) {
      setReplaceError('The new passwords do not match.');
      return;
    }
    setReplaceBusy(true);
    try {
      const valid = await invoke<boolean>('verifyPassword', { password: replaceCurrent });
      if (!valid) {
        setReplaceError('Your current password is not correct.');
        return;
      }
      const result = await invoke<{ recoveryKey: string; document: unknown }>('replaceVaultKey', {
        newPassword: replaceNew,
      });
      setReplaceCurrent('');
      setReplaceNew('');
      setReplaceConfirm('');
      setNewRecoveryKey(result.recoveryKey);
      setNewRecoverySaved(false);
      setNewRecoveryAck(false);
      setNewRecoverySuffix('');
      await refreshSnapshot();
    } catch (err) {
      setReplaceError(errorText(err));
    } finally {
      setReplaceBusy(false);
    }
  };

  const runRestoreCheck = async (): Promise<void> => {
    setCheckBusy(true);
    try {
      const result = await invoke<{ checked: number; passed: number; failed: number }>(
        'checkMonthlyRestoreCheck',
      );
      showToast({
        tone: result.failed > 0 ? 'error' : 'success',
        title: 'Restore check finished',
        body:
          result.checked === 0
            ? 'Enable the monthly restore check and save settings first.'
            : `${result.passed}/${result.checked} random file(s) downloaded and decrypted cleanly.`,
      });
      await refreshSnapshot();
    } catch (err) {
      showToast({ tone: 'error', title: 'Restore check could not run', body: errorText(err) });
    } finally {
      setCheckBusy(false);
    }
  };

  const recoveryText = useMemo(() => {
    if (!newRecoveryKey) return '';
    return [
      'ElfSync recovery key (new)',
      '==========================',
      '',
      newRecoveryKey,
      '',
      'Your vault key was replaced. This new recovery key is the only one that',
      'unlocks the new vault. Destroy the old printed or saved recovery key.',
      '',
      `Source and backup format: ${appInfo.sourceUrl}`,
      '',
    ].join('\n');
  }, [newRecoveryKey, appInfo.sourceUrl]);

  const saveNewRecovery = async (): Promise<void> => {
    try {
      const result = await invoke<{ saved: boolean }>('dialog.saveRecoveryKey', {
        text: recoveryText,
        suggestedName: 'ElfSync-recovery-key-new.txt',
      });
      if (result.saved) {
        setNewRecoverySaved(true);
        showToast({ tone: 'success', title: 'New recovery key saved' });
      }
    } catch (err) {
      showToast({ tone: 'error', title: 'Could not save the key', body: errorText(err) });
    }
  };

  const expectedSuffix = newRecoveryKey
    ? newRecoveryKey.replace(/[^0-9A-F]/gi, '').toUpperCase().slice(-6)
    : '';
  const typedSuffix = newRecoverySuffix.replace(/[^0-9A-F]/gi, '').toUpperCase();
  const suffixMatches = typedSuffix.length === 6 && typedSuffix === expectedSuffix;

  const destinationName =
    snapshot.vault?.destination === 'google-drive' ? 'Google Drive' : 'Test Drive (local fake)';
  const destinationDescription =
    snapshot.vault?.destination === 'google-drive'
      ? 'Your encrypted backup lives in Google Drive. ElfSync can only use the backup folder it creates for you.'
      : 'This build is using the local fake Drive for testing.';

  return (
    <div className="view view--settings" data-testid="settings-view">
      <div className="settings-grid">
        <div className="settings-main">
          <section className="panel">
            <div className="panel__heading">
              <div>
                <h3>
                  <UserRound size={18} /> Account & destination
                </h3>
                <p>{destinationDescription}</p>
              </div>
            </div>
            <div className="account-panel">
              <span className="account-panel__avatar">
                {auth.signedIn ? <Check size={20} /> : <Cloud size={20} />}
              </span>
              <div className="account-panel__copy">
                <strong>
                  {auth.signedIn
                    ? auth.account.name ?? auth.account.email ?? 'Google Drive connected'
                    : googleConfigured || testMode
                      ? 'Not connected to Google Drive'
                      : 'Google Drive isn’t available'}
                </strong>
                <span>
                  {auth.signedIn
                    ? auth.account.email ?? `${destinationName} · ${snapshot.folderName}`
                    : googleConfigured || testMode
                      ? 'Connect Google Drive to keep using your backup folder.'
                      : 'See README.md → Google setup if you built ElfSync yourself.'}
                </span>
              </div>
              {auth.signedIn ? (
                <button
                  type="button"
                  className="btn btn--secondary btn--sm"
                  data-testid="sign-out"
                  disabled={authBusy}
                  onClick={() => void signOut()}
                >
                  {authBusy ? <Spinner size={14} /> : <LogOut size={15} />} Sign out
                </button>
              ) : googleConfigured || testMode ? (
                <button
                  type="button"
                  className="btn btn--primary btn--sm"
                  data-testid="settings-sign-in"
                  disabled={authBusy}
                  onClick={() => void connectGoogle()}
                >
                  {authBusy ? <Spinner size={14} /> : <Cloud size={15} />}{' '}
                  {authBusy ? 'Waiting for Google…' : 'Connect Google Drive'}
                </button>
              ) : (
                <span className="pill pill--warn">Unavailable</span>
              )}
            </div>
            <div className="settings-meta-row">
              <span>
                <Cloud size={14} /> Folder: <strong>{snapshot.folderName}</strong>
              </span>
              <span>
                <ShieldCheck size={14} /> Encryption: XChaCha20-Poly1305 · Argon2id
              </span>
              <span>
                <Monitor size={14} /> Device: <strong>{snapshot.device?.name ?? 'this computer'}</strong>
              </span>
            </div>
          </section>

          <section className="panel">
            <div className="panel__heading">
              <div>
                <h3>
                  <Monitor size={18} /> Startup & tray
                </h3>
                <p>ElfSync stays quietly in the Windows tray so your files are always watched.</p>
              </div>
            </div>
            <div className="toggle-list">
              <Toggle
                checked={form.startWithWindows}
                onChange={(value) => setField('startWithWindows', value)}
                label="Start with Windows"
                description="Launch ElfSync when you sign in to Windows."
              />
              <Toggle
                checked={form.keepRunningInTray}
                onChange={(value) => setField('keepRunningInTray', value)}
                label="Keep running in the tray"
                description="Closing the window hides it to the notification area instead of quitting."
              />
            </div>
            <div className="panel__heading" style={{ marginTop: 8 }}>
              <div>
                <h3>
                  <Lock size={18} /> Password on start
                </h3>
                <p>
                  With Remember on, ElfSync stores the vault key (not the password) with Windows
                  safeStorage. Turn on Ask every time to require your password on each launch.
                </p>
              </div>
            </div>
            <div className="toggle-list">
              <Toggle
                checked={form.rememberPassword}
                onChange={(value) => setField('rememberPassword', value)}
                label="Remember password on this computer"
                description="Stores the vault key encrypted by Windows safeStorage. It protects against other Windows users, not other programs running as you."
              />
              <Toggle
                checked={form.askPasswordOnStart}
                onChange={(value) => setField('askPasswordOnStart', value)}
                label="Ask for password every time ElfSync starts"
                description="Overrides Remember on this computer: the stored vault key is cleared and the lock screen appears on every launch."
              />
            </div>
          </section>

          <section className="panel">
            <div className="panel__heading">
              <div>
                <h3>
                  <Bell size={18} /> Notifications
                </h3>
                <p>
                  Windows notifications appear for conflicts, lost Google access and when no backup
                  has succeeded for a while. Routine uploads stay silent.
                </p>
              </div>
            </div>
            <div className="number-setting">
              <label htmlFor="notify-hours">Warn when no backup has succeeded for</label>
              <div className="number-input">
                <input
                  id="notify-hours"
                  type="number"
                  min={1}
                  max={168}
                  value={form.notifyAfterHours}
                  onChange={(event) => setNumber('notifyAfterHours', event.target.value)}
                />
                <span>hours</span>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel__heading">
              <div>
                <h3>
                  <SlidersHorizontal size={18} /> Backup limits
                </h3>
                <p>Defaults can be tuned here. Files over the size limit are flagged, never silently skipped.</p>
              </div>
            </div>
            <div className="limit-grid">
              <label className="field">
                <span className="field__label">Maximum file size</span>
                <div className="number-input">
                  <input
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    data-testid="setting-max-size"
                    value={form.maxFileSizeMb}
                    onChange={(event) => setNumber('maxFileSizeMb', event.target.value)}
                  />
                  <span>MB</span>
                </div>
                <span className="field__hint">
                  Default 10 MB. You can raise it up to {Math.round(snapshot.settings.maxFileSizeLimitBytes / (1024 * 1024))} MB.
                </span>
              </label>
              <label className="field">
                <span className="field__label">Versions to keep</span>
                <div className="number-input">
                  <input
                    type="number"
                    min={1}
                    max={100}
                    data-testid="setting-versions"
                    value={form.versionsToKeep}
                    onChange={(event) => setNumber('versionsToKeep', event.target.value)}
                  />
                  <span>versions</span>
                </div>
                <span className="field__hint">
                  Counting the current one. Saves within {snapshot.settings.versionGroupMinutes} minutes count as one.
                </span>
              </label>
              <label className="field">
                <span className="field__label">Keep deleted files for</span>
                <div className="number-input">
                  <input
                    type="number"
                    min={1}
                    max={3650}
                    data-testid="setting-deleted-days"
                    value={form.keepDeletedDays}
                    onChange={(event) => setNumber('keepDeletedDays', event.target.value)}
                  />
                  <span>days</span>
                </div>
                <span className="field__hint">Deleted files stay restorable with their versions until the countdown ends.</span>
              </label>
            </div>
            <div className="toggle-list">
              <Toggle
                checked={form.monthlyRestoreCheck}
                onChange={(value) => setField('monthlyRestoreCheck', value)}
                label="Monthly restore check"
                description="Download and decrypt a few random files each month. A backup that has never been restored is unproven."
              />
            </div>
            <div className="panel__actions">
              <button
                type="button"
                className="btn btn--secondary"
                data-testid="run-restore-check"
                disabled={checkBusy}
                onClick={() => void runRestoreCheck()}
              >
                {checkBusy ? <Spinner size={16} /> : <RefreshCw size={16} />} Run a restore check now
              </button>
              <span className="muted">
                Sync checks Drive every {snapshot.settings.syncPollSeconds} seconds while running.
              </span>
            </div>
          </section>

          <section className="panel">
            <div className="panel__heading">
              <div>
                <h3>
                  <KeyRound size={18} /> Change password
                </h3>
                <p>
                  A normal change re-locks the vault key and does not re-upload files. Your recovery
                  key keeps working.
                </p>
              </div>
            </div>
            <div className="password-grid">
              <label className="field">
                <span className="field__label">Current password</span>
                <input
                  type="password"
                  data-testid="current-password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  placeholder="Current password"
                />
              </label>
              <label className="field">
                <span className="field__label">New password</span>
                <input
                  type="password"
                  data-testid="new-password"
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  placeholder="At least 12 characters"
                />
              </label>
              <label className="field">
                <span className="field__label">Confirm new password</span>
                <input
                  type="password"
                  data-testid="confirm-new-password"
                  value={confirmNewPassword}
                  onChange={(event) => setConfirmNewPassword(event.target.value)}
                  placeholder="Type it again"
                />
              </label>
            </div>
            <FieldError>{passwordError}</FieldError>
            <div className="panel__actions">
              <button
                type="button"
                className="btn btn--primary"
                data-testid="change-password"
                disabled={passwordBusy || !currentPassword || !newPassword || !confirmNewPassword}
                onClick={() => void changePassword()}
              >
                {passwordBusy ? <Spinner size={16} /> : <Lock size={16} />} Change password
              </button>
            </div>
          </section>

          <section className="panel panel--danger-soft">
            <div className="panel__heading">
              <div>
                <h3>
                  <TriangleAlert size={18} /> Replace vault key
                </h3>
                <p>
                  If your old password may have leaked, changing it is not enough: an attacker could
                  still hold a copy of the old locked key. Replacing the vault key re-encrypts and
                  re-uploads everything and creates a new recovery key.
                </p>
              </div>
            </div>
            <div className="password-grid">
              <label className="field">
                <span className="field__label">Current password</span>
                <input
                  type="password"
                  value={replaceCurrent}
                  onChange={(event) => setReplaceCurrent(event.target.value)}
                  placeholder="Confirm it is you"
                />
              </label>
              <label className="field">
                <span className="field__label">New password</span>
                <input
                  type="password"
                  value={replaceNew}
                  onChange={(event) => setReplaceNew(event.target.value)}
                  placeholder="At least 12 characters"
                />
              </label>
              <label className="field">
                <span className="field__label">Confirm new password</span>
                <input
                  type="password"
                  value={replaceConfirm}
                  onChange={(event) => setReplaceConfirm(event.target.value)}
                  placeholder="Type it again"
                />
              </label>
            </div>
            <FieldError>{replaceError}</FieldError>
            <div className="panel__actions">
              <button
                type="button"
                className="btn btn--danger-ghost"
                data-testid="replace-vault-key"
                disabled={replaceBusy || !replaceCurrent || !replaceNew || !replaceConfirm}
                onClick={() => void replaceVaultKey()}
              >
                {replaceBusy ? <Spinner size={16} /> : <RefreshCw size={16} />}
                {replaceBusy ? 'Re-encrypting everything…' : 'Replace vault key & re-upload everything'}
              </button>
            </div>
          </section>
        </div>

        <aside className="settings-side">
          <div className="settings-side__sticky">
            <div className={`settings-save${dirty ? ' settings-save--dirty' : ''}`}>
              <div>
                <strong>{dirty ? 'You have unsaved changes' : 'Settings are up to date'}</strong>
                <span>Saved to this computer and applied immediately.</span>
              </div>
              <button
                type="button"
                className="btn btn--primary btn--full"
                data-testid="save-settings"
                disabled={!dirty || saving}
                onClick={() => void saveSettings()}
              >
                {saving ? <Spinner size={16} /> : savedPulse ? <Check size={16} /> : <Save size={16} />}
                {saving ? 'Saving…' : savedPulse ? 'Saved' : 'Save changes'}
              </button>
            </div>
            <div className="settings-card">
              <span className="settings-card__icon">
                <Database size={18} />
              </span>
              <h4>What stays on this computer</h4>
              <ul>
                <li>Your remembered vault key is encrypted by Windows with Electron safeStorage.</li>
                <li>It protects against other Windows users, not other programs running as you.</li>
                <li>Original files are unencrypted on disk — BitLocker is recommended for a stolen laptop.</li>
                <li>Passwords, recovery keys and file contents never appear in logs.</li>
              </ul>
            </div>
            <div className="settings-card">
              <span className="settings-card__icon">
                <HardDrive size={18} />
              </span>
              <h4>About ElfSync</h4>
              <p>
                Version {appInfo.version} · {appInfo.license}
              </p>
              <button
                type="button"
                className="btn btn--secondary btn--sm"
                data-testid="open-about"
                onClick={() => setAboutOpen(true)}
              >
                Open About ElfSync
              </button>
            </div>
          </div>
        </aside>
      </div>

      <Modal
        open={aboutOpen}
        title="About ElfSync"
        subtitle={appInfo.tagline}
        onClose={() => setAboutOpen(false)}
        size="sm"
      >
        <div className="about-modal" data-testid="about-modal">
          <BrandMark />
          <p className="about-modal__copy">
            {appInfo.name} keeps encrypted copies of the files you choose in your own Google Drive.
            Everything is encrypted on this computer before it is uploaded, and only you hold the
            password and recovery key.
          </p>
          <dl className="about-modal__meta">
            <div>
              <dt>Version</dt>
              <dd data-testid="about-version">{appInfo.version}</dd>
            </div>
            <div>
              <dt>License</dt>
              <dd>{appInfo.license}</dd>
            </div>
            <div>
              <dt>Source code</dt>
              <dd>
                <button
                  type="button"
                  className="link-btn about-modal__link"
                  data-testid="about-source-link"
                  onClick={() =>
                    void invoke('app.openExternal', { url: appInfo.sourceUrl }).catch(() => undefined)
                  }
                >
                  {appInfo.sourceUrl.replace(/^https?:\/\//, '')} <ExternalLink size={13} />
                </button>
              </dd>
            </div>
          </dl>
          <button
            type="button"
            className="btn btn--primary btn--full"
            data-testid="about-close"
            onClick={() => setAboutOpen(false)}
          >
            Close
          </button>
        </div>
      </Modal>

      <Modal
        open={newRecoveryKey !== null}
        title="Your new recovery key"
        subtitle="The vault key was replaced. Save this new recovery key and destroy the old one."
        onClose={() => {
          if (newRecoveryAck && suffixMatches) setNewRecoveryKey(null);
        }}
        size="md"
      >
        <div className="recovery-key" data-testid="new-recovery-key">
          {(newRecoveryKey ?? '').split('-').map((group, index) => (
            <span key={`${group}-${index}`}>{group}</span>
          ))}
        </div>
        <div className="recovery-actions">
          <button type="button" className="btn btn--secondary" onClick={() => void saveNewRecovery()}>
            <Save size={16} /> Save as file
          </button>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() =>
              void invoke('dialog.printRecoveryKey', { text: recoveryText }).catch(() => undefined)
            }
          >
            <Printer size={16} /> Print
          </button>
        </div>
        {newRecoverySaved && (
          <div className="callout callout--mint">
            <Check size={17} />
            <div>
              <strong>New key saved</strong>
              <span>Destroy any old copy of the previous recovery key.</span>
            </div>
          </div>
        )}
        <label className="checkbox-row">
          <input
            type="checkbox"
            checked={newRecoveryAck}
            onChange={(event) => setNewRecoveryAck(event.target.checked)}
          />
          <span>I saved the new recovery key and removed the old one.</span>
        </label>
        <label className="field">
          <span className="field__label">Retype the last 6 characters</span>
          <input
            value={newRecoverySuffix}
            onChange={(event) => setNewRecoverySuffix(event.target.value)}
            placeholder="Last 6 characters"
          />
        </label>
        <button
          type="button"
          className="btn btn--primary btn--full"
          disabled={!newRecoveryAck || !suffixMatches}
          onClick={() => setNewRecoveryKey(null)}
        >
          Done
        </button>
      </Modal>
    </div>
  );
}
