import { AlertTriangle, CheckCircle2, ShieldCheck, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { IconButton } from '../forms/IconButton';

export interface ToastItem {
  id: string;
  title: string;
  body?: string;
  tone?: 'info' | 'success' | 'warn' | 'error';
}

export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}): ReactNode {
  return (
    <div className="toast-stack" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast--${toast.tone ?? 'info'}`}>
          <div className="toast__icon">
            {toast.tone === 'success' ? (
              <CheckCircle2 size={18} />
            ) : toast.tone === 'error' || toast.tone === 'warn' ? (
              <AlertTriangle size={18} />
            ) : (
              <ShieldCheck size={18} />
            )}
          </div>
          <div className="toast__copy">
            <strong>{toast.title}</strong>
            {toast.body && <span>{toast.body}</span>}
          </div>
          <IconButton
            className="toast__close"
            onClick={() => onDismiss(toast.id)}
            aria-label="Dismiss notification"
          >
            <X size={15} />
          </IconButton>
        </div>
      ))}
    </div>
  );
}
