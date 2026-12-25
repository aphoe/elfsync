import {
  AlertTriangle,
  ArrowLeft,
  Clock,
  Eye,
  FileText,
  Filter,
  FolderOpen,
  GitMerge,
  History,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type {
  EngineSnapshot,
  ItemDetailView as ItemDetail,
  ItemMode,
  RestoreSummary,
  VersionView,
} from '../../common/engine/types';
import type { IgnorePreview } from '../../common/engine/ignore';
import { errorText, invoke } from '../api';
import {
  basename,
  formatBytes,
  formatDateTime,
  groupVersionsForHistory,
  kindLabel,
  pauseReasonText,
  relativeTime,
  shortHash,
} from '../format';
import { ModeBadge, Pill, ProcessingFilesList, StatusBadge } from '../components/data-display';
import { ItemIcon } from '../components/domain';
import {
  BigLoading,
  Callout,
  EmptyState,
  InlineMessage,
  InlineSpinner,
  Spinner,
  type ToastItem,
} from '../components/feedback';
import { Button, LinkButton, RadioCards } from '../components/forms';
import { Modal, Panel } from '../components/layout';

interface ItemDetailViewProps {
  snapshot: EngineSnapshot;
  itemId: string;
  onBack: () => void;
  showToast: (toast: Omit<ToastItem, 'id'>) => void;
  onOpenConflicts: () => void;
  refreshSnapshot: () => Promise<void>;
}

interface PreviewState {
  version: VersionView;
  filePath: string;
  loading: boolean;
  text: string | null;
  binary: boolean;
  size: number;
  hash: string;
  error?: string;
}

export function ItemDetailView({
  snapshot,
  itemId,
  onBack,
  showToast,
  onOpenConflicts,
  refreshSnapshot,
}: ItemDetailViewProps): ReactNode {
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [rulesText, setRulesText] = useState('');
  const [ignorePreview, setIgnorePreview] = useState<IgnorePreview | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [keepBackup, setKeepBackup] = useState(true);
  const [rulesDirty, setRulesDirty] = useState(false);

  const snapshotItem = snapshot.items.find((item) => item.id === itemId);

  const load = useCallback(async (): Promise<void> => {
    try {
      const next = await invoke<ItemDetail | null>('getItemDetail', { itemId });
      setDetail(next);
      if (next && !rulesDirty) setRulesText(next.item.ignoreRules.join('\n'));
    } catch (err) {
      showToast({ tone: 'error', title: 'Could not open this item', body: errorText(err) });
    } finally {
      setLoading(false);
    }
  }, [itemId, rulesDirty, showToast]);

  useEffect(() => {
    setLoading(true);
    setIgnorePreview(null);
    setRulesDirty(false);
    void load();
    // Run only when the selected item changes; snapshot updates refresh below.
  }, [itemId]);

  useEffect(() => {
    if (!loading) void load();
    // Refresh when the queue or conflicts change (for example after a backup).
  }, [snapshot.queueCount, snapshot.lastBackupAt, snapshot.conflicts.length, snapshotItem?.status]);

  const item = detail?.item;

  const runAction = async (key: string, action: () => Promise<void>): Promise<void> => {
    setBusyAction(key);
    try {
      await action();
      await load();
      await refreshSnapshot();
    } catch (err) {
      showToast({ tone: 'error', title: 'That action did not finish', body: errorText(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const changeMode = (mode: ItemMode): void => {
    if (!item || item.mode === mode) return;
    void runAction('mode', async () => {
      await invoke('setItemMode', { itemId, mode });
      showToast({
        tone: 'success',
        title: `Switched to ${mode === 'sync' ? 'Sync' : 'Backup'} mode`,
        body:
          mode === 'sync'
            ? 'Linked computers will now upload changes and check Drive every 15 seconds.'
            : 'Only this computer uploads; other computers can browse and restore.',
      });
    });
  };

  const backupNow = (): void => {
    void runAction('backup', async () => {
      await invoke('backupNow');
      showToast({ tone: 'info', title: 'Backup check finished' });
    });
  };

  const previewVersion = async (filePath: string, version: VersionView): Promise<void> => {
    setPreview({
      version,
      filePath,
      loading: true,
      text: null,
      binary: false,
      size: version.size,
      hash: version.contentHash,
    });
    try {
      const result = await invoke<{
        text: string | null;
        binary: boolean;
        size: number;
        hash: string;
        contentBase64: string | null;
      }>('previewVersion', { versionId: version.id });
      setPreview({
        version,
        filePath,
        loading: false,
        text: result.text,
        binary: result.binary,
        size: result.size,
        hash: result.hash,
      });
    } catch (err) {
      setPreview((current) =>
        current ? { ...current, loading: false, error: errorText(err) } : current,
      );
    }
  };

  const restoreVersion = (version: VersionView): void => {
    void runAction(`restore-${version.id}`, async () => {
      const summary = await invoke<RestoreSummary>('restoreVersion', { versionId: version.id });
      if (summary.failed.length > 0) {
        const failed = summary.failed[0]!;
        showToast({
          tone: 'error',
          title: 'That version could not be restored',
          body: failed.previousVersionId
            ? `${failed.reason}. A previous version is available.`
            : failed.reason,
        });
        return;
      }
      showToast({
        tone: 'success',
        title: 'Older version restored',
        body: 'Saved as a new current version, so this rollback can itself be undone.',
      });
    });
  };

  const runIgnorePreview = async (): Promise<void> => {
    setBusyAction('preview-ignore');
    try {
      const result = await invoke<IgnorePreview>('previewIgnoreRules', {
        itemId,
        rules: rulesText.split(/\r?\n/),
      });
      setIgnorePreview(result);
    } catch (err) {
      showToast({ tone: 'error', title: 'Could not preview those rules', body: errorText(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const saveRules = (): void => {
    void runAction('save-rules', async () => {
      await invoke('setIgnoreRules', { itemId, rules: rulesText.split(/\r?\n/) });
      setRulesDirty(false);
      showToast({
        tone: 'success',
        title: 'Ignore rules saved',
        body: 'Existing backups are kept; new changes matching the rules are skipped.',
      });
    });
  };

  const confirmStop = (): void => {
    void runAction('stop', async () => {
      await invoke('stopProtecting', { itemId, keepBackup });
      showToast({
        tone: keepBackup ? 'info' : 'warn',
        title: keepBackup ? 'Stopped protecting this item' : 'Protection and backup removed',
        body: keepBackup
          ? 'The existing backup is still available in Restore.'
          : 'Its encrypted versions were removed from the backup.',
      });
      setStopOpen(false);
      onBack();
    });
  };

  if (loading && !detail) {
    return (
      <div className="view">
        <BigLoading size={26}>Loading item…</BigLoading>
      </div>
    );
  }
  if (!detail || !item) {
    return (
      <div className="view">
        <LinkButton onClick={onBack}>
          <ArrowLeft size={15} /> Back to files
        </LinkButton>
        <EmptyState title="That item is no longer protected" />
      </div>
    );
  }

  const pauseText = item.paused ? pauseReasonText(item.pauseReason) : null;

  return (
    <div className="view view--detail" data-testid="item-detail-view">
      <button type="button" className="back-link" onClick={onBack} data-testid="detail-back">
        <ArrowLeft size={16} /> All protected items
      </button>

      <div className="detail-hero">
        <div className="detail-hero__main">
          <ItemIcon kind={item.type} size="lg" iconSize={28} />
          <div className="detail-hero__copy">
            <div className="detail-hero__title">
              <h2>{item.name}</h2>
              <ModeBadge mode={item.mode} />
              <StatusBadge status={item.status} />
            </div>
            <p className="detail-hero__path" title={item.path}>
              {item.path}
            </p>
            <div className="detail-hero__stats">
              <span>
                <FileText size={14} /> {item.fileCount} file{item.fileCount === 1 ? '' : 's'}
              </span>
              <span>
                <Clock size={14} /> Last backup {relativeTime(item.lastBackupAt)}
              </span>
              <span>
                <History size={14} /> {snapshot.settings.versionsToKeep} versions kept
              </span>
            </div>
          </div>
        </div>
        <div className="detail-hero__actions">
          {item.paused ? (
            <Button
              data-testid="resume-item"
              disabled={busyAction !== null}
              icon={busyAction === 'resume' ? <Spinner size={16} /> : <Play size={16} />}
              onClick={() =>
                void runAction('resume', async () => {
                  await invoke('resumeItem', { itemId });
                  showToast({ tone: 'success', title: 'Item resumed' });
                })
              }
            >
              Resume
            </Button>
          ) : (
            <Button
              variant="secondary"
              data-testid="pause-item"
              disabled={busyAction !== null}
              icon={<Pause size={16} />}
              onClick={() =>
                void runAction('pause', async () => {
                  await invoke('pauseItem', { itemId });
                  showToast({ tone: 'info', title: 'Item paused' });
                })
              }
            >
              Pause
            </Button>
          )}
          <Button
            variant="secondary"
            data-testid="detail-backup-now"
            disabled={busyAction !== null}
            icon={busyAction === 'backup' ? <Spinner size={16} /> : <RefreshCw size={16} />}
            onClick={backupNow}
          >
            Back up now
          </Button>
          <Button
            variant="ghost"
            icon={<FolderOpen size={16} />}
            onClick={() =>
              void invoke('app.showItemInFolder', { path: item.path }).catch(() => undefined)
            }
          >
            Show in Explorer
          </Button>
        </div>
      </div>

      {pauseText && (
        <Callout tone="warn" icon={<AlertTriangle size={18} />} title="This item is paused">
          {pauseText}
        </Callout>
      )}
      {item.error && !pauseText && (
        <Callout tone="danger" icon={<AlertTriangle size={18} />} title="Needs attention">
          {item.error}
        </Callout>
      )}
      {item.conflictCount > 0 && (
        <Callout
          tone="conflict"
          icon={<GitMerge size={18} />}
          title={`${item.conflictCount} conflict${item.conflictCount === 1 ? '' : 's'} need your decision`}
          onClick={onOpenConflicts}
        >
          Open the merge view to compare this computer with the other one.
        </Callout>
      )}

      <Panel
        title="Mode"
        description="Choose whether only this computer uploads, or every linked computer shares changes."
      >
        <div className="mode-cards">
          <button
            type="button"
            className={`mode-card${item.mode === 'backup' ? ' mode-card--active' : ''}`}
            data-testid="mode-backup"
            disabled={busyAction !== null}
            onClick={() => changeMode('backup')}
          >
            <span className="mode-card__title">
              <ShieldCheck size={17} /> Backup
            </span>
            <span>Only this computer uploads. Other computers can browse and restore. No conflicts.</span>
          </button>
          <button
            type="button"
            className={`mode-card${item.mode === 'sync' ? ' mode-card--active' : ''}`}
            data-testid="mode-sync"
            disabled={busyAction !== null}
            onClick={() => changeMode('sync')}
          >
            <span className="mode-card__title">
              <GitMerge size={17} /> Sync
            </span>
            <span>
              Every linked computer uploads and receives changes automatically. Text merges cleanly;
              same-line edits open the merge view.
            </span>
          </button>
        </div>
      </Panel>

      <Panel
        title="Files & version history"
        description={
          <>
            Every change is uploaded. Saves within the same{' '}
            {snapshot.settings.versionGroupMinutes} minutes count as one version; the last{' '}
            {snapshot.settings.versionsToKeep} versions are kept.
          </>
        }
      >
        <ProcessingFilesList
          files={snapshot.processingFiles.filter((file) => file.itemId === itemId)}
          title="Files being processed in this item"
        />
        {detail.files.length === 0 ? (
          <InlineSpinner>Waiting for the first file scan…</InlineSpinner>
        ) : (
          <div className="file-history-list">
            {detail.files.map((file) => {
              const groups = groupVersionsForHistory(file.versions);
              return (
                <div key={file.fileId} className="file-history" data-testid={`file-row-${file.fileId}`}>
                  <div className="file-history__header">
                    <div className="file-history__title">
                      <span className="file-history__icon">
                        <FileText size={17} />
                      </span>
                      <div>
                        <strong>{basename(file.relativePath)}</strong>
                        <span className="file-history__path">{file.relativePath}</span>
                      </div>
                      {file.deleted && (
                        <Pill tone="danger">
                          Deleted {file.deletedAt ? relativeTime(file.deletedAt) : ''}
                        </Pill>
                      )}
                    </div>
                    <div className="file-history__meta">
                      {!file.deleted && <span>{formatBytes(file.size)}</span>}
                      {!file.deleted && <span>{formatDateTime(file.modifiedTime)}</span>}
                      <span className="hash-chip" title={file.currentHash ?? undefined}>
                        {shortHash(file.currentHash)}
                      </span>
                    </div>
                  </div>
                  <div className="version-list">
                    {groups.map((group) => {
                      const version = group.representative;
                      return (
                        <div
                          key={version.id}
                          className={`version-row${version.isCurrent ? ' version-row--current' : ''}`}
                          data-testid="version-row"
                        >
                          <span className="version-row__dot" />
                          <div className="version-row__copy">
                            <div className="version-row__title">
                              <strong>
                                {formatDateTime(version.createdAt)}
                              </strong>
                              {version.isCurrent && <Pill tone="mint">Current</Pill>}
                              {version.deleted && <Pill tone="danger">Deleted</Pill>}
                              <Pill tone="neutral">{kindLabel(version.kind)}</Pill>
                              {group.savesInGroup > 1 && (
                                <Pill tone="neutral">{group.savesInGroup} saves grouped</Pill>
                              )}
                            </div>
                            <span className="version-row__meta">
                              {formatBytes(version.size)} · {version.deviceName} ·{' '}
                              {shortHash(version.contentHash)}
                            </span>
                          </div>
                          <div className="version-row__actions">
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={version.deleted}
                              icon={<Eye size={14} />}
                              onClick={() => void previewVersion(file.relativePath, version)}
                            >
                              Preview
                            </Button>
                            {!version.isCurrent && !version.deleted && (
                              <Button
                                variant="secondary"
                                size="sm"
                                data-testid="restore-version"
                                disabled={busyAction !== null}
                                icon={
                                  busyAction === `restore-${version.id}` ? (
                                    <Spinner size={14} />
                                  ) : (
                                    <RotateCcw size={14} />
                                  )
                                }
                                onClick={() => restoreVersion(version)}
                              >
                                Restore
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      {item.type === 'folder' && (
        <Panel
          title="Ignore rules"
          description={
            <>
              Gitignore-style patterns, one per line. ElfSync never reads your project’s own{' '}
              <code>.gitignore</code>, so <code>.env</code> and secrets stay protected.
            </>
          }
          aside={<Filter size={18} />}
        >
          <textarea
            className="textarea textarea--mono"
            data-testid="ignore-rules"
            rows={6}
            value={rulesText}
            onChange={(event) => {
              setRulesText(event.target.value);
              setRulesDirty(true);
              setIgnorePreview(null);
            }}
            spellCheck={false}
          />
          <div className="panel__actions">
            <Button
              variant="secondary"
              data-testid="preview-ignore"
              disabled={busyAction !== null}
              icon={busyAction === 'preview-ignore' ? <Spinner size={16} /> : <Eye size={16} />}
              onClick={() => void runIgnorePreview()}
            >
              Preview which files are skipped
            </Button>
            <Button
              data-testid="save-ignore"
              disabled={busyAction !== null || !rulesDirty}
              icon={busyAction === 'save-rules' ? <Spinner size={16} /> : <Save size={16} />}
              onClick={saveRules}
            >
              Save rules
            </Button>
          </div>
          {ignorePreview && (
            <div className="ignore-preview" data-testid="ignore-preview">
              <div className="ignore-preview__col ignore-preview__col--skip">
                <strong>Skipped ({ignorePreview.skipped.length})</strong>
                {ignorePreview.skipped.length === 0 ? (
                  <span className="muted">No files would be skipped.</span>
                ) : (
                  <ul>
                    {ignorePreview.skipped.slice(0, 60).map((path) => (
                      <li key={path}>{path}</li>
                    ))}
                  </ul>
                )}
                {ignorePreview.skipped.length > 60 && (
                  <span className="muted">…and {ignorePreview.skipped.length - 60} more</span>
                )}
              </div>
              <div className="ignore-preview__col">
                <strong>Kept ({ignorePreview.kept.length})</strong>
                {ignorePreview.kept.length === 0 ? (
                  <span className="muted">No files would be kept.</span>
                ) : (
                  <ul>
                    {ignorePreview.kept.slice(0, 60).map((path) => (
                      <li key={path}>{path}</li>
                    ))}
                  </ul>
                )}
                {ignorePreview.kept.length > 60 && (
                  <span className="muted">…and {ignorePreview.kept.length - 60} more</span>
                )}
              </div>
            </div>
          )}
        </Panel>
      )}

      <Panel
        tone="danger"
        title="Stop protecting this item"
        description="You can keep its existing encrypted backup for restores, or remove the backup as well."
        aside={<ShieldOff size={18} />}
      >
        <Button
          variant="danger-ghost"
          data-testid="stop-protecting"
          icon={<Trash2 size={16} />}
          onClick={() => {
            setKeepBackup(true);
            setStopOpen(true);
          }}
        >
          Stop protecting…
        </Button>
      </Panel>

      <Modal
        open={stopOpen}
        title={`Stop protecting ${item.name}?`}
        subtitle="Choose what happens to the existing backup. Keeping it is the default."
        onClose={() => setStopOpen(false)}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setStopOpen(false)}>
              Cancel
            </Button>
            <Button
              variant={keepBackup ? 'primary' : 'danger'}
              data-testid="confirm-stop"
              disabled={busyAction === 'stop'}
              icon={busyAction === 'stop' ? <Spinner size={16} /> : <Trash2 size={16} />}
              onClick={confirmStop}
            >
              {keepBackup ? 'Stop protecting, keep backup' : 'Stop and remove backup'}
            </Button>
          </>
        }
      >
        <RadioCards
          name="stop-mode"
          value={keepBackup ? 'keep' : 'remove'}
          onChange={(value) => setKeepBackup(value === 'keep')}
          options={[
            {
              value: 'keep',
              label: 'Keep the existing backup (recommended)',
              description:
                'ElfSync stops watching this item, but its encrypted versions remain available to browse and restore.',
            },
            {
              value: 'remove',
              tone: 'danger',
              label: 'Remove its existing backup',
              description:
                'Stops watching and removes this item’s encrypted files, records and history from the backup destination. This cannot be undone.',
            },
          ]}
        />
      </Modal>

      <Modal
        open={preview !== null}
        title={preview ? `Preview · ${basename(preview.filePath)}` : 'Preview'}
        subtitle={
          preview
            ? `${formatDateTime(preview.version.createdAt)} · ${formatBytes(preview.size)} · ${shortHash(preview.hash)}`
            : undefined
        }
        onClose={() => setPreview(null)}
        size="lg"
      >
        {preview?.loading ? (
          <BigLoading size={24}>Decrypting a temporary preview…</BigLoading>
        ) : preview?.error ? (
          <Callout
            tone="danger"
            icon={<AlertTriangle size={18} />}
            title="Preview unavailable"
          >
            {preview.error}
          </Callout>
        ) : preview?.binary ? (
          <InlineMessage>
            <FileText size={18} /> This is a binary file, so there is no text preview. It can still
            be restored and verified by hash.
          </InlineMessage>
        ) : (
          <pre className="preview-code" data-testid="preview-text">
            {preview?.text ?? ''}
          </pre>
        )}
      </Modal>
    </div>
  );
}

