import type { ReactNode } from 'react';
import { faviconUrl } from '../../assets';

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
