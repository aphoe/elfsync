import { ChevronRight, FileText, GitMerge, History } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ItemView } from '../../../common/engine/types';
import { pauseReasonText, relativeTime } from '../../format';
import { ModeBadge } from '../data-display/ModeBadge';
import { Pill } from '../data-display/Pill';
import { StatusBadge } from '../data-display/StatusBadge';
import { ItemIcon } from './ItemIcon';

export function ProtectedItemCard({
  item,
  onOpen,
}: {
  item: ItemView;
  onOpen: () => void;
}): ReactNode {
  const pauseText = item.paused ? pauseReasonText(item.pauseReason) : null;
  return (
    <button
      type="button"
      className={`item-card item-card--${item.status}`}
      data-testid={`item-card-${item.id}`}
      data-item-name={item.name}
      onClick={onOpen}
    >
      <ItemIcon kind={item.type} />
      <span className="item-card__main">
        <span className="item-card__top">
          <strong className="item-card__name">{item.name}</strong>
          <ModeBadge mode={item.mode} />
          {item.conflictCount > 0 && (
            <Pill tone="danger">
              <GitMerge size={12} /> {item.conflictCount} conflict
              {item.conflictCount === 1 ? '' : 's'}
            </Pill>
          )}
        </span>
        <span className="item-card__path" title={item.path}>
          {item.path}
        </span>
        {pauseText && <span className="item-card__pause">{pauseText}</span>}
        {item.error && !pauseText && <span className="item-card__error">{item.error}</span>}
        <span className="item-card__meta">
          <span>
            <FileText size={13} /> {item.fileCount} file{item.fileCount === 1 ? '' : 's'}
          </span>
          <span>
            <History size={13} /> Last backup {relativeTime(item.lastBackupAt)}
          </span>
        </span>
      </span>
      <span className="item-card__side">
        <StatusBadge status={item.status} />
        <ChevronRight size={19} className="item-card__chevron" />
      </span>
    </button>
  );
}
