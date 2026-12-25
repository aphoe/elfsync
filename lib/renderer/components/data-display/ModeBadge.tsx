import type { ReactNode } from 'react';
import type { ItemMode } from '../../../common/engine/types';
import { modeLabel } from '../../format';

export function ModeBadge({ mode }: { mode: ItemMode }): ReactNode {
  return (
    <span className={`mode-badge mode-badge--${mode}`}>
      <span className="mode-badge__dot" />
      {modeLabel(mode)}
    </span>
  );
}
