import { FileText, Folder, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';

export type ItemIconKind = 'file' | 'folder' | 'deleted';

export interface ItemIconProps {
  kind: ItemIconKind;
  size?: 'sm' | 'md' | 'lg';
  iconSize?: number;
  deleted?: boolean;
}

export function ItemIcon({
  kind,
  size = 'md',
  iconSize,
  deleted = false,
}: ItemIconProps): ReactNode {
  const isDeleted = deleted || kind === 'deleted';
  const classKind = kind === 'deleted' ? 'deleted' : kind;
  const classes = [
    'item-icon',
    `item-icon--${classKind}`,
    size === 'sm' ? 'item-icon--sm' : '',
    size === 'lg' ? 'item-icon--lg' : '',
    isDeleted && classKind !== 'deleted' ? 'item-icon--deleted' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const dimension = iconSize ?? (size === 'sm' ? 15 : size === 'lg' ? 28 : 22);
  const Icon = isDeleted ? Trash2 : kind === 'folder' ? Folder : FileText;
  return (
    <span className={classes}>
      <Icon size={dimension} />
    </span>
  );
}
