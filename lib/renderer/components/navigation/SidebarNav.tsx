import {
  Activity,
  CheckCircle2,
  FolderLock,
  GitMerge,
  RotateCcw,
  Settings as SettingsIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { EngineSnapshot } from '../../../common/engine/types';

export type MainTab = 'files' | 'conflicts' | 'restore' | 'activity' | 'settings';

const NAV_ITEMS: Array<{
  id: MainTab;
  label: string;
  icon: typeof FolderLock;
  hint: string;
}> = [
  { id: 'files', label: 'Files', icon: FolderLock, hint: 'Protected files and folders' },
  { id: 'conflicts', label: 'Conflicts', icon: GitMerge, hint: 'Decisions waiting for you' },
  { id: 'restore', label: 'Restore', icon: RotateCcw, hint: 'Browse and restore by path' },
  { id: 'activity', label: 'Activity', icon: Activity, hint: 'Uploads, restores and errors' },
  { id: 'settings', label: 'Settings', icon: SettingsIcon, hint: 'Account, security and limits' },
];

export interface SidebarNavProps {
  snapshot: EngineSnapshot;
  tab: MainTab;
  onSelect: (tab: MainTab) => void;
}

export function SidebarNav({ snapshot, tab, onSelect }: SidebarNavProps): ReactNode {
  return (
    <nav className="sidebar__nav" aria-label="Main navigation">
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const active = tab === item.id;
        const badge =
          item.id === 'conflicts'
            ? snapshot.conflicts.length
            : item.id === 'files'
              ? snapshot.items.length
              : 0;
        return (
          <button
            key={item.id}
            type="button"
            data-testid={`nav-${item.id}`}
            className={`nav-item${active ? ' nav-item--active' : ''}`}
            onClick={() => onSelect(item.id)}
            title={item.hint}
          >
            <Icon size={18} />
            <span className="nav-item__label">{item.label}</span>
            {badge > 0 && (
              <span className={`nav-item__badge${item.id === 'conflicts' ? ' nav-item__badge--alert' : ''}`}>
                {badge}
              </span>
            )}
            {item.id === 'conflicts' && snapshot.conflicts.length === 0 && (
              <span className="nav-item__ok">
                <CheckCircle2 size={13} />
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
