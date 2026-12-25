import { AlertTriangle, CloudOff, GitMerge, Pause, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ItemStatus } from '../../../common/engine/types';
import { statusMeta } from '../../format';
import { Spinner } from '../feedback/Spinner';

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
