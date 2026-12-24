import {
  AlertTriangle,
  ChevronRight,
  Clock,
  FileText,
  Folder,
  GitMerge,
  History,
  Plus,
  ShieldCheck,
  UploadCloud,
} from 'lucide-react';
import { useRef, useState, type DragEvent, type ReactNode } from 'react';
import type { EngineSnapshot, ItemView } from '../../../../../packages/engine/src/types';
import { errorText, invoke } from '../api';
import { pauseReasonText, relativeTime } from '../format';
import {
  ModeBadge,
  ProcessingFilesList,
  Spinner,
  StatusBadge,
  type ToastItem,
} from '../components/ui';

interface FilesViewProps {
  snapshot: EngineSnapshot;
  onOpenItem: (itemId: string) => void;
  showToast: (toast: Omit<ToastItem, 'id'>) => void;
  refreshSnapshot: () => Promise<void>;
}

export function FilesView({
  snapshot,
  onOpenItem,
  showToast,
  refreshSnapshot,
}: FilesViewProps): ReactNode {
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const [menuOpen, setMenuOpen] = useState(false);

  const addFromDialog = async (kind: 'file' | 'folder'): Promise<void> => {
    setMenuOpen(false);
    setBusy(true);
    try {
      const chosen = await invoke<{ paths: string[] }>('dialog.choosePaths', {
        kind,
        multiple: false,
      });
      if (!chosen.paths || chosen.paths.length === 0) return;
      for (const chosenPath of chosen.paths) {
        await invoke('addItem', { path: chosenPath, mode: 'backup' });
      }
      showToast({
        tone: 'success',
        title: kind === 'folder' ? 'Folder added' : 'File added',
        body: 'ElfSync is encrypting and backing up your first version now.',
      });
      await refreshSnapshot();
    } catch (err) {
      showToast({ tone: 'error', title: 'Could not add that item', body: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const addDroppedPaths = async (paths: string[]): Promise<void> => {
    if (paths.length === 0) return;
    setBusy(true);
    try {
      for (const dropped of paths) {
        await invoke('addItem', { path: dropped, mode: 'backup' });
      }
      showToast({
        tone: 'success',
        title: paths.length === 1 ? 'Added to ElfSync' : `${paths.length} items added`,
        body: 'Encrypted on this computer and queued for Drive.',
      });
      await refreshSnapshot();
    } catch (err) {
      showToast({ tone: 'error', title: 'Could not add that item', body: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    const paths = Array.from(event.dataTransfer.files)
      .map((file) => window.elfsync.getPathForFile(file))
      .filter((value) => value.length > 0);
    if (paths.length === 0) {
      showToast({
        tone: 'warn',
        title: 'Could not read that drop',
        body: 'Use Add file or Add folder, or drag the file straight from Explorer.',
      });
      return;
    }
    void addDroppedPaths(paths);
  };

  const totalFiles = snapshot.items.reduce((sum, item) => sum + item.fileCount, 0);
  const errorCount = snapshot.items.filter((item) => item.status === 'error').length;
  const activeItems = snapshot.items;

  return (
    <div className="view view--files" data-testid="files-view">
      <div className="stat-grid">
        <div className="stat-card">
          <span className="stat-card__icon stat-card__icon--teal">
            <ShieldCheck size={20} />
          </span>
          <div>
            <span className="stat-card__label">Protected items</span>
            <strong>{snapshot.items.length}</strong>
            <small>{snapshot.items.filter((item) => item.mode === 'sync').length} in Sync mode</small>
          </div>
        </div>
        <div className="stat-card">
          <span className="stat-card__icon stat-card__icon--mint">
            <FileText size={20} />
          </span>
          <div>
            <span className="stat-card__label">Files watched</span>
            <strong>{totalFiles}</strong>
            <small>Changes copied within seconds</small>
          </div>
        </div>
        <div className="stat-card">
          <span className="stat-card__icon stat-card__icon--blue">
            <Clock size={20} />
          </span>
          <div>
            <span className="stat-card__label">Last backup</span>
            <strong className="stat-card__strong--sm">{relativeTime(snapshot.lastBackupAt)}</strong>
            <small>{snapshot.lastBackupAt ? 'Confirmed by the backup destination' : 'Add a file to begin'}</small>
          </div>
        </div>
        <div className={`stat-card${snapshot.conflicts.length > 0 ? ' stat-card--attention' : ''}`}>
          <span className="stat-card__icon stat-card__icon--amber">
            <GitMerge size={20} />
          </span>
          <div>
            <span className="stat-card__label">Needs a decision</span>
            <strong>{snapshot.conflicts.length}</strong>
            <small>{snapshot.conflicts.length > 0 ? 'Open Conflicts to resolve' : 'Nothing waiting on you'}</small>
          </div>
        </div>
      </div>

      <div
        className={`dropzone${dragging ? ' dropzone--dragging' : ''}`}
        data-testid="dropzone"
        onDragEnter={(event) => {
          event.preventDefault();
          dragDepth.current += 1;
          setDragging(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={(event) => {
          event.preventDefault();
          dragDepth.current -= 1;
          if (dragDepth.current <= 0) setDragging(false);
        }}
        onDrop={onDrop}
      >
        <span className="dropzone__art">
          <UploadCloud size={24} />
        </span>
        <div className="dropzone__copy">
          <strong>{dragging ? 'Drop to protect these files' : 'Protect a file or folder'}</strong>
          <span>Drop it here, or choose what to back up. Subfolders are included automatically.</span>
        </div>
        <div className="dropzone__actions">
          <div className="split-button">
            <button
              type="button"
              className="btn btn--primary"
              data-testid="add-folder-button"
              disabled={busy}
              onClick={() => void addFromDialog('folder')}
            >
              {busy ? <Spinner size={16} /> : <Folder size={17} />}
              Add folder
            </button>
            <button
              type="button"
              className="btn btn--primary split-button__caret"
              aria-label="More add options"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
            >
              <Plus size={16} />
            </button>
            {menuOpen && (
              <div className="split-menu">
                <button
                  type="button"
                  data-testid="add-file-button"
                  onClick={() => void addFromDialog('file')}
                >
                  <FileText size={16} /> Add a single file
                </button>
                <button type="button" onClick={() => void addFromDialog('folder')}>
                  <Folder size={16} /> Add a folder
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="section-heading">
        <div>
          <h2>Your protected items</h2>
          <p>
            Each item shows one status. “Backed up” appears only after the destination confirms the
            upload.
          </p>
        </div>
        {snapshot.queueCount > 0 && (
          <span className="pill pill--warn">
            <Spinner size={12} /> {snapshot.queueCount} queued
          </span>
        )}
      </div>

      <ProcessingFilesList files={snapshot.processingFiles} title="Files being processed" />

      {activeItems.length === 0 ? (
        <div className="empty-state" data-testid="files-empty">
          <span className="empty-state__art">
            <Folder size={34} />
          </span>
          <h3>Nothing protected yet</h3>
          <p>
            Choose a folder of documents, a project, or a single important file. ElfSync encrypts
            every saved change and copies it to your backup folder.
          </p>
          <div className="empty-state__actions">
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy}
              onClick={() => void addFromDialog('folder')}
            >
              <Folder size={17} /> Add your first folder
            </button>
            <button
              type="button"
              className="btn btn--secondary"
              disabled={busy}
              onClick={() => void addFromDialog('file')}
            >
              <FileText size={17} /> Add a file
            </button>
          </div>
        </div>
      ) : (
        <div className="item-list" data-testid="items-list">
          {activeItems.map((item) => (
            <ItemRow key={item.id} item={item} onOpen={() => onOpenItem(item.id)} />
          ))}
        </div>
      )}

      {errorCount > 0 && (
        <div className="callout callout--danger view-callout">
          <AlertTriangle size={18} />
          <div>
            <strong>{errorCount} item{errorCount === 1 ? '' : 's'} need attention</strong>
            <span>Open the item to see what happened. Queued changes are kept, never silently skipped.</span>
          </div>
        </div>
      )}
    </div>
  );
}

function ItemRow({ item, onOpen }: { item: ItemView; onOpen: () => void }): ReactNode {
  const pauseText = item.paused ? pauseReasonText(item.pauseReason) : null;
  return (
    <button
      type="button"
      className={`item-card item-card--${item.status}`}
      data-testid={`item-card-${item.id}`}
      data-item-name={item.name}
      onClick={onOpen}
    >
      <span className={`item-icon item-icon--${item.type}`}>
        {item.type === 'folder' ? <Folder size={22} /> : <FileText size={22} />}
      </span>
      <span className="item-card__main">
        <span className="item-card__top">
          <strong className="item-card__name">{item.name}</strong>
          <ModeBadge mode={item.mode} />
          {item.conflictCount > 0 && (
            <span className="pill pill--danger">
              <GitMerge size={12} /> {item.conflictCount} conflict{item.conflictCount === 1 ? '' : 's'}
            </span>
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
