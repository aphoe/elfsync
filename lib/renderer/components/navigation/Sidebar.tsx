import { DatabaseBackup } from 'lucide-react';
import type { ReactNode } from 'react';
import type { EngineSnapshot } from '../../../common/engine/types';
import { BrandMark } from '../brand/BrandMark';
import { SidebarNav, type MainTab } from './SidebarNav';
import { SidebarStatus } from './SidebarStatus';

export interface SidebarProps {
  snapshot: EngineSnapshot;
  tab: MainTab;
  actionBusy: string | null;
  onSelectTab: (tab: MainTab) => void;
  onBackupNow: () => void;
  onTogglePause: () => void;
}

export function Sidebar({
  snapshot,
  tab,
  actionBusy,
  onSelectTab,
  onBackupNow,
  onTogglePause,
}: SidebarProps): ReactNode {
  return (
    <aside className="sidebar">
      <div className="sidebar__brand">
        <BrandMark compact />
      </div>

      <div className="sidebar__vault">
        <span className="sidebar__vault-icon">
          <DatabaseBackup size={17} />
        </span>
        <div>
          <strong>{snapshot.folderName}</strong>
          <span>
            {snapshot.vault?.destination === 'google-drive' ? 'Google Drive' : 'Test Drive'} ·{' '}
            {snapshot.device?.name ?? 'this PC'}
          </span>
        </div>
      </div>

      <SidebarNav snapshot={snapshot} tab={tab} onSelect={onSelectTab} />

      <div className="sidebar__spacer" />

      <SidebarStatus
        snapshot={snapshot}
        actionBusy={actionBusy}
        onBackupNow={onBackupNow}
        onTogglePause={onTogglePause}
      />
    </aside>
  );
}
