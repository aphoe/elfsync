import { KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { logoUrl } from '../assets';
import { errorText, invoke } from '../api';
import { FieldError, Spinner } from './ui';

interface LockScreenProps {
  sourceUrl: string;
  onUnlocked: () => Promise<void> | void;
}

export function LockScreen({ sourceUrl, onUnlocked }: LockScreenProps): ReactNode {
  const [mode, setMode] = useState<'password' | 'recovery'>('password');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unlock = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      if (mode === 'password') {
        await invoke('unlockWithPassword', { password: secret });
      } else {
        await invoke('unlockWithRecoveryKey', { recoveryKey: secret });
      }
      await onUnlocked();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="lock-shell">
      <div className="lock-orb lock-orb--one" />
      <div className="lock-orb lock-orb--two" />
      <div className="lock-card">
        <img className="lock-card__logo" src={logoUrl} alt="ElfSync" draggable={false} />
        <span className="eyebrow">Welcome back</span>
        <h1>Unlock your vault</h1>
        <p className="lede">
          Your backup is locked on this computer. Enter your encryption password to continue keeping
          your files safe.
        </p>
        <div className="segmented">
          <button
            type="button"
            className={mode === 'password' ? 'segmented__item segmented__item--active' : 'segmented__item'}
            onClick={() => {
              setMode('password');
              setSecret('');
              setError(null);
            }}
          >
            Password
          </button>
          <button
            type="button"
            className={mode === 'recovery' ? 'segmented__item segmented__item--active' : 'segmented__item'}
            onClick={() => {
              setMode('recovery');
              setSecret('');
              setError(null);
            }}
          >
            Recovery key
          </button>
        </div>
        <label className="field">
          <span className="field__label">
            {mode === 'password' ? 'Encryption password' : 'Recovery key'}
          </span>
          <div className="input-with-icon">
            {mode === 'password' ? <Lock size={17} /> : <KeyRound size={17} />}
            <input
              type={mode === 'password' ? 'password' : 'text'}
              data-testid="lock-secret"
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && secret && !busy) void unlock();
              }}
              placeholder={
                mode === 'password'
                  ? 'Your encryption password'
                  : 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX'
              }
              autoFocus
            />
          </div>
          <span className="field__hint">
            {mode === 'password'
              ? 'A forgotten password has no email reset — switch to Recovery key if you saved one.'
              : 'Type the recovery key you saved as a file or printed during setup.'}
          </span>
        </label>
        <FieldError>{error}</FieldError>
        <button
          type="button"
          className="btn btn--primary btn--lg btn--full"
          data-testid="lock-unlock"
          disabled={busy || secret.trim().length === 0}
          onClick={() => void unlock()}
        >
          {busy ? <Spinner size={17} /> : <Lock size={17} />}
          Unlock ElfSync
        </button>
        <div className="lock-card__foot">
          <ShieldCheck size={15} />
          <span>Nothing is decrypted or uploaded until you unlock.</span>
        </div>
        <button
          type="button"
          className="link-btn lock-card__source"
          onClick={() => void invoke('app.openExternal', { url: sourceUrl }).catch(() => undefined)}
        >
          ElfSync source code · AGPL-3.0-only
        </button>
      </div>
    </div>
  );
}
