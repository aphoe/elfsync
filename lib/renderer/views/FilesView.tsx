import {
  AlertTriangle,
  Clock,
  FileText,
  Folder,
  GitMerge,
  Plus,
  ShieldCheck,
  UploadCloud,
} from 'lucide-react';
import { useRef, useState, type DragEvent, type ReactNode } from 'react';
import type { EngineSnapshot } from '../../common/engine/types';
import { errorText, invoke } from '../api';
import { relativeTime } from '../format';
import { Pill, ProcessingFilesList, StatCard } from '../components/data-display';
import { ProtectedItemCard } from '../components/domain';
import { Callout, EmptyState, Spinner, type ToastItem } from '../components/feedback';
import { Button } from '../components/forms';
import { SectionHeading } from '../components/layout';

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
        <StatCard
          icon={<ShieldCheck size={20} />}
          tone="teal"
          label="Protected items"
          value={snapshot.items.length}
          hint={`${snapshot.items.filter((item) => item.mode === 'sync').length} in Sync mode`}
        />
        <StatCard
          icon={<FileText size={20} />}
          tone="mint"
          label="Files watched"
          value={totalFiles}
          hint="Changes copied within seconds"
        />
        <StatCard
          icon={<Clock size={20} />}
          tone="blue"
          label="Last backup"
          value={relativeTime(snapshot.lastBackupAt)}
          smallValue
          hint={
            snapshot.lastBackupAt
              ? 'Confirmed by the backup destination'
              : 'Add a file to begin'
          }
        />
        <StatCard
          icon={<GitMerge size={20} />}
          tone="amber"
          label="Needs a decision"
          value={snapshot.conflicts.length}
          attention={snapshot.conflicts.length > 0}
          hint={
            snapshot.conflicts.length > 0
              ? 'Open Conflicts to resolve'
              : 'Nothing waiting on you'
          }
        />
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
            <Button
              variant="primary"
              data-testid="add-folder-button"
              disabled={busy}
              onClick={() => void addFromDialog('folder')}
              icon={busy ? <Spinner size={16} /> : <Folder size={17} />}
            >
              Add folder
            </Button>
            <Button
              variant="primary"
              className="split-button__caret"
              aria-label="More add options"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((open) => !open)}
              icon={<Plus size={16} />}
            />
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

      <SectionHeading
        title="Your protected items"
        description="Each item shows one status. “Backed up” appears only after the destination confirms the upload."
        aside={
          snapshot.queueCount > 0 ? (
            <Pill tone="warn">
              <Spinner size={12} /> {snapshot.queueCount} queued
            </Pill>
          ) : undefined
        }
      />

      <ProcessingFilesList files={snapshot.processingFiles} title="Files being processed" />

      {activeItems.length === 0 ? (
        <EmptyState
          testId="files-empty"
          art={<Folder size={34} />}
          title="Nothing protected yet"
          description="Choose a folder of documents, a project, or a single important file. ElfSync encrypts every saved change and copies it to your backup folder."
          actions={
            <>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => void addFromDialog('folder')}
                icon={<Folder size={17} />}
              >
                Add your first folder
              </Button>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() => void addFromDialog('file')}
                icon={<FileText size={17} />}
              >
                Add a file
              </Button>
            </>
          }
        />
      ) : (
        <div className="item-list" data-testid="items-list">
          {activeItems.map((item) => (
            <ProtectedItemCard key={item.id} item={item} onOpen={() => onOpenItem(item.id)} />
          ))}
        </div>
      )}

      {errorCount > 0 && (
        <Callout
          tone="danger"
          className="view-callout"
          icon={<AlertTriangle size={18} />}
          title={`${errorCount} item${errorCount === 1 ? '' : 's'} need attention`}
        >
          Open the item to see what happened. Queued changes are kept, never silently skipped.
        </Callout>
      )}
    </div>
  );
}
