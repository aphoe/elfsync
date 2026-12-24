import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  FileText,
  GitMerge,
  LoaderCircle,
  Pause,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import type { ItemMode, ItemStatus, ProcessingFileView } from '../../../../../packages/engine/src/types';
import { faviconUrl } from '../assets';
import { modeLabel, statusMeta } from '../format';

export function BrandMark({ compact = false }: { compact?: boolean }): ReactNode {
  return (
    <div className={`brand-mark${compact ? ' brand-mark--compact' : ''}`}>
      <span className="brand-mark__icon">
        <img src={faviconUrl} alt="" draggable={false} />
      </span>
      <span className="brand-mark__text">
        <strong>ElfSync</strong>
        {!compact && <small>Your files, quietly kept.</small>}
      </span>
    </div>
  );
}

export function Spinner({ size = 18, className = '' }: { size?: number; className?: string }): ReactNode {
  return <LoaderCircle size={size} className={`spin ${className}`.trim()} aria-hidden="true" />;
}

export function StatusBadge({ status }: { status: ItemStatus }): ReactNode {
  const meta = statusMeta(status);
  const icon =
    meta.tone === 'ok' ? (
      <ShieldCheck size={14} />
    ) : meta.tone === 'working' ? (
      <Spinner size={14} />
    ) : meta.tone === 'waiting' ? (
      <CloudOff size={14} />
    ) : meta.tone === 'paused' ? (
      <Pause size={14} />
    ) : meta.tone === 'conflict' ? (
      <GitMerge size={14} />
    ) : (
      <AlertTriangle size={14} />
    );
  return (
    <span className={`status-badge status-badge--${meta.tone}`}>
      {icon}
      {meta.label}
    </span>
  );
}

export function ProcessingFilesList({
  files,
  title = 'Processing files',
}: {
  files: ProcessingFileView[];
  title?: string;
}): ReactNode {
  if (files.length === 0) return null;
  return (
    <div className="processing-panel" data-testid="processing-files">
      <div className="processing-panel__heading">
        <Spinner size={15} />
        <strong>{title}</strong>
        <span>{files.length} in progress</span>
      </div>
      <div className="processing-list">
        {files.map((file) => {
          const percent = Math.round(Math.max(0, Math.min(1, file.progress)) * 100);
          const stageLabel = file.waiting
            ? 'Waiting for connection'
            : file.deleting
              ? 'Removing backup copy'
              : file.stage === 'queued'
                ? 'Preparing upload'
                : file.stage === 'uploaded'
                  ? 'Finishing upload'
                  : 'Finishing up';
          return (
            <div
              key={`${file.itemId}-${file.relativePath}`}
              className="processing-file"
              data-testid="processing-file"
              data-path={file.relativePath}
            >
              <div className="processing-file__row">
                <span className="processing-file__name" title={file.relativePath}>
                  <FileText size={14} />
                  {file.relativePath}
                </span>
                <span className="processing-file__percent">{percent}%</span>
              </div>
              <div
                className="processing-file__bar"
                role="progressbar"
                aria-label={`${file.relativePath} progress`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
              >
                <span style={{ width: `${percent}%` }} />
              </div>
              <span className="processing-file__stage">{stageLabel}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function ModeBadge({ mode }: { mode: ItemMode }): ReactNode {
  return (
    <span className={`mode-badge mode-badge--${mode}`}>
      <span className="mode-badge__dot" />
      {modeLabel(mode)}
    </span>
  );
}

export function Pill({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: 'neutral' | 'mint' | 'warn' | 'danger';
}): ReactNode {
  return <span className={`pill pill--${tone}`}>{children}</span>;
}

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
          <button
            type="button"
            className="icon-btn icon-btn--ghost toast__close"
            onClick={() => onDismiss(toast.id)}
            aria-label="Dismiss notification"
          >
            <X size={15} />
          </button>
        </div>
      ))}
    </div>
  );
}

export function Modal({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
  size = 'md',
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
}): ReactNode {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="modal-overlay" role="presentation" onMouseDown={onClose}>
      <div
        className={`modal modal--${size}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal__header">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button type="button" className="icon-btn icon-btn--ghost" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </header>
        <div className="modal__body">{children}</div>
        {footer && <footer className="modal__footer">{footer}</footer>}
      </div>
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}): ReactNode {
  return (
    <label className={`toggle-row${disabled ? ' toggle-row--disabled' : ''}`}>
      <span className="toggle-row__copy">
        <strong>{label}</strong>
        {description && <span>{description}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        className={`toggle${checked ? ' toggle--on' : ''}`}
        onClick={() => onChange(!checked)}
      >
        <span className="toggle__thumb" />
      </button>
    </label>
  );
}

export function FieldError({ children }: { children?: ReactNode }): ReactNode {
  if (!children) return null;
  return <div className="field-error">{children}</div>;
}

export function ProgressDots({
  steps,
  current,
}: {
  steps: string[];
  current: number;
}): ReactNode {
  return (
    <div className="progress-steps" aria-label={`Step ${current + 1} of ${steps.length}`}>
      {steps.map((step, index) => (
        <div
          key={step}
          className={`progress-step${index === current ? ' progress-step--current' : ''}${
            index < current ? ' progress-step--done' : ''
          }`}
        >
          <span className="progress-step__dot">{index < current ? '✓' : index + 1}</span>
          <span className="progress-step__label">{step}</span>
        </div>
      ))}
    </div>
  );
}
