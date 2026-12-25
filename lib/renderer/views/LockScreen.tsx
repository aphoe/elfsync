import { KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { errorText, invoke } from '../api';
import { logoUrl } from '../assets';
import { FieldError, Spinner } from '../components/feedback';
import { Button, Field, LinkButton, SegmentedControl, TextInput } from '../components/forms';

interface LockScreenProps {
  sourceUrl: string;
  onUnlocked: () => Promise<void> | void;
}

type UnlockMode = 'password' | 'recovery';

export function LockScreen({ sourceUrl, onUnlocked }: LockScreenProps): ReactNode {
  const [mode, setMode] = useState<UnlockMode>('password');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const changeMode = (next: UnlockMode): void => {
    setMode(next);
    setSecret('');
    setError(null);
  };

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
        <SegmentedControl
          value={mode}
          onChange={changeMode}
          options={[
            { value: 'password', label: 'Password' },
            { value: 'recovery', label: 'Recovery key' },
          ]}
        />
        <Field
          label={mode === 'password' ? 'Encryption password' : 'Recovery key'}
          hint={
            mode === 'password'
              ? 'A forgotten password has no email reset — switch to Recovery key if you saved one.'
              : 'Type the recovery key you saved as a file or printed during setup.'
          }
        >
          <div className="input-with-icon">
            {mode === 'password' ? <Lock size={17} /> : <KeyRound size={17} />}
            <TextInput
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
        </Field>
        <FieldError>{error}</FieldError>
        <Button
          size="lg"
          full
          data-testid="lock-unlock"
          disabled={busy || secret.trim().length === 0}
          icon={busy ? <Spinner size={17} /> : <Lock size={17} />}
          onClick={() => void unlock()}
        >
          Unlock ElfSync
        </Button>
        <div className="lock-card__foot">
          <ShieldCheck size={15} />
          <span>Nothing is decrypted or uploaded until you unlock.</span>
        </div>
        <LinkButton
          className="lock-card__source"
          onClick={() => void invoke('app.openExternal', { url: sourceUrl }).catch(() => undefined)}
        >
          ElfSync source code · AGPL-3.0-only
        </LinkButton>
      </div>
    </div>
  );
}
