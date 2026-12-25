import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  CloudDownload,
  Download,
  FileText,
  FolderTree,
  History,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  SkipForward,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type {
  ConflictPolicy,
  EngineSnapshot,
  RestoreBrowseEntry,
  RestoreConflict,
  RestoreIssue,
  RestoreRequest,
  RestoreSummary,
} from '../../common/engine/types';
import { errorText, invoke } from '../api';
import { MetaTile, Pill, SummaryStat } from '../components/data-display';
import { ItemIcon } from '../components/domain';
import {
  BigLoading,
  Callout,
  EmptyState,
  InlineMessage,
  Spinner,
  type ToastItem,
} from '../components/feedback';
import { Button, Checkbox, RadioCards, TextInput } from '../components/forms';
import { Modal } from '../components/layout';
import {
  basename,
  formatBytes,
  formatDateTime,
  kindLabel,
  relativeTime,
  shortHash,
} from '../format';

interface RestoreViewProps {
  snapshot: EngineSnapshot;
  homeInfo: { homeDir: string; username: string };
  showToast: (toast: Omit<ToastItem, 'id'>) => void;
  refreshSnapshot: () => Promise<void>;
}

type Policy = Exclude<ConflictPolicy, 'ask'>;

function effectiveVersionId(entry: RestoreBrowseEntry, choice: string | undefined): string {
  if (choice) return choice;
  if (entry.currentVersionId) return entry.currentVersionId;
  return entry.versions.find((version) => !version.deleted)?.id ?? '';
}

export function RestoreView({
  snapshot,
  homeInfo,
  showToast,
  refreshSnapshot,
}: RestoreViewProps): ReactNode {
  const [entries, setEntries] = useState<RestoreBrowseEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [activeFileId, setActiveFileId] = useState<string | null>(null);
  const [versionChoice, setVersionChoice] = useState<Record<string, string | undefined>>({});
  const [mappings, setMappings] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [summary, setSummary] = useState<RestoreSummary | null>(null);
  const [lastRequest, setLastRequest] = useState<RestoreRequest | null>(null);
  const [pendingRequest, setPendingRequest] = useState<RestoreRequest | null>(null);
  const [decisionConflicts, setDecisionConflicts] = useState<RestoreConflict[]>([]);
  const [policy, setPolicy] = useState<Policy>('replace');

  const loadEntries = useCallback(async (showSpinner = false): Promise<void> => {
    if (showSpinner) setRefreshing(true);
    setError(null);
    try {
      const next = await invoke<RestoreBrowseEntry[]>('getRestoreBrowse');
      setEntries(next);
      setActiveFileId((current) => current ?? next[0]?.fileId ?? null);
      const roots = [...new Set(next.map((entry) => entry.originalRoot))];
      if (roots.length > 0) {
        const proposed = await invoke<Record<string, string>>('planRestoreRoots', {
          originalRoots: roots,
          homeDir: homeInfo.homeDir,
          username: homeInfo.username,
        });
        setMappings((current) => ({ ...proposed, ...current }));
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [homeInfo.homeDir, homeInfo.username]);

  useEffect(() => {
    void loadEntries();
    // Refresh automatically when a backup completes while this tab is open.
  }, [snapshot.lastBackupAt]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return entries;
    return entries.filter(
      (entry) =>
        entry.originalPath.toLowerCase().includes(query) ||
        entry.itemName.toLowerCase().includes(query) ||
        entry.relativePath.toLowerCase().includes(query),
    );
  }, [entries, search]);

  const activeEntry = useMemo(
    () => entries.find((entry) => entry.fileId === activeFileId) ?? null,
    [entries, activeFileId],
  );

  const toggleSelected = (fileId: string, checked: boolean): void => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(fileId);
      else next.delete(fileId);
      return next;
    });
  };

  const toggleAll = (checked: boolean): void => {
    if (checked) setSelected(new Set(filtered.map((entry) => entry.fileId)));
    else setSelected(new Set());
  };

  const selectionsFor = (ids: string[]): Array<{ fileId: string; versionId?: string }> =>
    ids.map((fileId) => {
      const entry = entries.find((candidate) => candidate.fileId === fileId);
      const versionId = entry ? effectiveVersionId(entry, versionChoice[fileId]) : undefined;
      return { fileId, ...(versionId ? { versionId } : {}) };
    });

  const runRestore = async (request: RestoreRequest, source: string): Promise<void> => {
    setBusy(source);
    setError(null);
    try {
      const result = await invoke<RestoreSummary>('restore', request);
      if (result.needsDecision.length > 0) {
        setPendingRequest(request);
        setDecisionConflicts(result.needsDecision);
        setPolicy('replace');
        return;
      }
      setLastRequest(request);
      setSummary(result);
      await loadEntries();
      await refreshSnapshot();
      if (result.restored.length > 0) {
        showToast({
          tone: 'success',
          title: 'Restore finished',
          body: `${result.restored.length} file${result.restored.length === 1 ? '' : 's'} restored.`,
        });
      }
    } catch (err) {
      showToast({ tone: 'error', title: 'Restore could not run', body: errorText(err) });
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const chooseTargetAndDownload = async (): Promise<void> => {
    if (selected.size === 0) return;
    setBusy('choose');
    try {
      const chosen = await invoke<{ paths: string[] }>('dialog.choosePaths', { kind: 'folder' });
      if (!chosen.paths || chosen.paths.length === 0) return;
      await runRestore(
        {
          mode: 'download',
          selections: selectionsFor([...selected]),
          targetDir: chosen.paths[0]!,
          conflictPolicy: 'ask',
        },
        'download',
      );
    } catch (err) {
      showToast({ tone: 'error', title: 'Could not choose a folder', body: errorText(err) });
    } finally {
      setBusy((current) => (current === 'choose' ? null : current));
    }
  };

  const quickSelected = (): void => {
    if (selected.size === 0) return;
    void runRestore(
      {
        mode: 'quick_selected',
        selections: selectionsFor([...selected]),
        rootMappings: mappings,
        conflictPolicy: 'ask',
      },
      'quick-selected',
    );
  };

  const quickAll = (): void => {
    void runRestore(
      {
        mode: 'quick_all',
        rootMappings: mappings,
        conflictPolicy: 'ask',
      },
      'quick-all',
    );
  };

  const confirmPolicy = (): void => {
    if (!pendingRequest) return;
    const next = { ...pendingRequest, conflictPolicy: policy };
    setDecisionConflicts([]);
    setPendingRequest(null);
    void runRestore(next, 'policy');
  };

  const restorePrevious = (issue: RestoreIssue): void => {
    if (!issue.previousVersionId || !issue.fileId || !lastRequest) return;
    const request: RestoreRequest = {
      ...lastRequest,
      selections: [{ fileId: issue.fileId, versionId: issue.previousVersionId }],
      mode: lastRequest.mode === 'quick_all' ? 'quick_selected' : lastRequest.mode,
      conflictPolicy: 'replace',
    };
    setSummary(null);
    void runRestore(request, 'previous');
  };

  const selectedEntries = entries.filter((entry) => selected.has(entry.fileId));
  const roots = [...new Set(entries.map((entry) => entry.originalRoot))];
  const activeVersion = activeEntry
    ? effectiveVersionId(activeEntry, versionChoice[activeEntry.fileId])
    : '';

  return (
    <div className="view view--restore" data-testid="restore-view">
      <div className="restore-toolbar">
        <div>
          <span className="eyebrow">Backup browser</span>
          <h2>Restore your files by original path</h2>
          <p>
            Current files, older versions and deleted files are all here. Deleted files stay
            restorable for {snapshot.settings.keepDeletedDays} days. Downloads are decrypted and
            checked before anything is written.
          </p>
        </div>
        <Button
          variant="secondary"
          data-testid="restore-refresh"
          disabled={refreshing}
          icon={refreshing ? <Spinner size={16} /> : <RefreshCw size={16} />}
          onClick={() => void loadEntries(true)}
        >
          Refresh list
        </Button>
      </div>

      {error && (
        <Callout
          tone="danger"
          icon={<AlertTriangle size={18} />}
          title="Could not load the backup list"
        >
          {error}
        </Callout>
      )}

      {loading ? (
        <BigLoading size={26}>Reading the encrypted backup index…</BigLoading>
      ) : entries.length === 0 ? (
        <EmptyState
          testId="restore-empty"
          art={<CloudDownload size={34} />}
          title="No backed-up files yet"
          description="Once a protected item finishes its first backup, it appears here by its original path."
        />
      ) : (
        <div className="restore-layout">
          <section className="restore-browser">
            <div className="restore-browser__search">
              <Search size={16} />
              <TextInput
                data-testid="restore-search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search original paths…"
                aria-label="Search backed up files"
              />
            </div>
            <div className="restore-browser__toolbar">
              <Checkbox
                variant="inline"
                checked={filtered.length > 0 && filtered.every((entry) => selected.has(entry.fileId))}
                onChange={toggleAll}
                label="Select all"
              />
              <span className="muted">
                {selected.size} of {entries.length} selected
              </span>
            </div>
            <div className="restore-list">
              {filtered.map((entry) => {
                const active = entry.fileId === activeFileId;
                const checked = selected.has(entry.fileId);
                return (
                  <div
                    key={entry.fileId}
                    className={`restore-row${active ? ' restore-row--active' : ''}`}
                    data-testid="restore-row"
                    data-path={entry.originalPath}
                    onClick={() => setActiveFileId(entry.fileId)}
                  >
                    <input
                      type="checkbox"
                      data-testid="restore-checkbox"
                      checked={checked}
                      onClick={(event) => event.stopPropagation()}
                      onChange={(event) => toggleSelected(entry.fileId, event.target.checked)}
                      aria-label={`Select ${entry.originalPath}`}
                    />
                    <ItemIcon kind="file" size="sm" iconSize={15} deleted={entry.deleted} />
                    <span className="restore-row__copy">
                      <strong>{basename(entry.originalPath)}</strong>
                      <span title={entry.originalPath}>{entry.originalPath}</span>
                    </span>
                    <span className="restore-row__side">
                      {entry.deleted ? (
                        <Pill tone="danger">Deleted</Pill>
                      ) : (
                        <span className="muted">{formatBytes(entry.size)}</span>
                      )}
                      <Pill tone="neutral">{entry.versions.length} v</Pill>
                    </span>
                  </div>
                );
              })}
              {filtered.length === 0 && (
                <InlineMessage>No files match “{search}”.</InlineMessage>
              )}
            </div>
          </section>

          <section className="restore-detail">
            {activeEntry ? (
              <>
                <div className="restore-detail__head">
                  <ItemIcon
                    kind={activeEntry.deleted ? 'deleted' : 'file'}
                    size="lg"
                    iconSize={24}
                  />
                  <div>
                    <div className="restore-detail__title">
                      <h3>{basename(activeEntry.originalPath)}</h3>
                      {activeEntry.deleted && (
                        <Pill tone="danger">
                          Deleted {activeEntry.deletedAt ? relativeTime(activeEntry.deletedAt) : ''}
                        </Pill>
                      )}
                      <Pill tone="neutral">{activeEntry.mode === 'sync' ? 'Sync' : 'Backup'}</Pill>
                    </div>
                    <p className="restore-detail__path" data-testid="restore-active-path">
                      {activeEntry.originalPath}
                    </p>
                  </div>
                </div>

                <div className="restore-detail__grid">
                  <MetaTile label="Protected item" value={activeEntry.itemName} />
                  <MetaTile
                    label="Original folder"
                    value={activeEntry.originalRoot}
                    title={activeEntry.originalRoot}
                  />
                  <MetaTile label="Versions kept" value={activeEntry.versions.length} />
                </div>

                <div className="restore-versions">
                  <div className="restore-versions__head">
                    <History size={17} />
                    <h4>Choose a version</h4>
                    <span className="muted">Selected files use the version chosen here.</span>
                  </div>
                  <div className="version-choices">
                    {activeEntry.versions.map((version) => {
                      const checked = activeVersion === version.id;
                      return (
                        <label
                          key={version.id}
                          className={`version-choice${checked ? ' version-choice--active' : ''}${
                            version.deleted ? ' version-choice--disabled' : ''
                          }`}
                        >
                          <input
                            type="radio"
                            name={`version-${activeEntry.fileId}`}
                            checked={checked}
                            disabled={version.deleted}
                            onChange={() =>
                              setVersionChoice((current) => ({
                                ...current,
                                [activeEntry.fileId]: version.id,
                              }))
                            }
                          />
                          <span className="version-choice__dot" />
                          <span className="version-choice__copy">
                            <strong>
                              {formatDateTime(version.createdAt)}
                              {version.isCurrent && !version.deleted && (
                                <Pill tone="mint">Current</Pill>
                              )}
                              {version.deleted && <Pill tone="danger">Deleted</Pill>}
                              <Pill tone="neutral">{kindLabel(version.kind)}</Pill>
                            </strong>
                            <span>
                              {formatBytes(version.size)} · {version.deviceName} · {shortHash(version.contentHash)}
                            </span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div className="restore-actions">
                  <Button
                    size="lg"
                    data-testid="download-selected"
                    disabled={busy !== null || selected.size === 0}
                    icon={
                      busy === 'choose' || busy === 'download' ? (
                        <Spinner size={17} />
                      ) : (
                        <Download size={17} />
                      )
                    }
                    onClick={() => void chooseTargetAndDownload()}
                  >
                    Download selected ({selected.size})
                  </Button>
                  <Button
                    variant="secondary"
                    size="lg"
                    data-testid="quick-restore-selected"
                    disabled={busy !== null || selected.size === 0}
                    icon={
                      busy === 'quick-selected' ? (
                        <Spinner size={17} />
                      ) : (
                        <RotateCcw size={17} />
                      )
                    }
                    onClick={quickSelected}
                  >
                    Quick restore selected
                  </Button>
                  <Button
                    variant="secondary"
                    size="lg"
                    data-testid="quick-restore-all"
                    disabled={busy !== null}
                    icon={busy === 'quick-all' ? <Spinner size={17} /> : <FolderTree size={17} />}
                    onClick={quickAll}
                  >
                    Quick restore everything
                  </Button>
                </div>
                <p className="restore-actions__hint">
                  Download saves selected files to any folder. Quick restore puts them back at their
                  original paths, or the mapped paths below. Deleted files are included in Quick
                  restore everything only if you select them.
                </p>

                <div className="restore-mapping">
                  <div className="restore-mapping__head">
                    <div>
                      <h4>Where quick restore writes</h4>
                      <span>
                        If your Windows username or drive letter changed, edit the new location for
                        each original root.
                      </span>
                    </div>
                    <Pill tone="neutral">
                      {roots.length} root{roots.length === 1 ? '' : 's'}
                    </Pill>
                  </div>
                  <div className="mapping-rows">
                    {roots.map((root) => (
                      <div key={root} className="mapping-row">
                        <span className="mapping-row__from" title={root}>
                          {root}
                        </span>
                        <ArrowRight size={15} />
                        <TextInput
                          data-testid="restore-mapping-input"
                          value={mappings[root] ?? root}
                          onChange={(event) =>
                            setMappings((current) => ({ ...current, [root]: event.target.value }))
                          }
                          aria-label={`New location for ${root}`}
                          spellCheck={false}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <InlineMessage>Select a file on the left to see its versions.</InlineMessage>
            )}
          </section>
        </div>
      )}

      {selectedEntries.length > 0 && (
        <div className="restore-selection-summary">
          <Check size={15} /> {selectedEntries.length} file
          {selectedEntries.length === 1 ? '' : 's'} selected for the next restore.
        </div>
      )}

      <Modal
        open={decisionConflicts.length > 0}
        title="Some destination files already exist"
        subtitle="Choose what to do with a different file already at the destination. Your choice applies to all conflicts in this restore."
        onClose={() => {
          setDecisionConflicts([]);
          setPendingRequest(null);
        }}
        size="md"
        footer={
          <>
            <Button
              variant="ghost"
              onClick={() => {
                setDecisionConflicts([]);
                setPendingRequest(null);
              }}
            >
              Cancel restore
            </Button>
            <Button
              data-testid="restore-confirm-policy"
              disabled={busy !== null}
              icon={busy === 'policy' ? <Spinner size={16} /> : <ArrowRight size={16} />}
              onClick={confirmPolicy}
            >
              Continue restore
            </Button>
          </>
        }
      >
        <div className="decision-list" data-testid="restore-conflict-modal">
          {decisionConflicts.slice(0, 8).map((conflict) => (
            <div key={conflict.path} className="decision-row">
              <FileText size={15} />
              <span title={conflict.path}>{conflict.path}</span>
            </div>
          ))}
          {decisionConflicts.length > 8 && (
            <span className="muted">…and {decisionConflicts.length - 8} more existing files.</span>
          )}
        </div>
        <RadioCards
          name="restore-policy"
          value={policy}
          onChange={setPolicy}
          className="radio-cards--compact"
          options={[
            {
              value: 'replace',
              label: 'Replace existing files',
              description:
                'Overwrite the different file at the destination with the restored version.',
              testId: 'restore-policy-replace',
            },
            {
              value: 'keep_both',
              label: 'Keep both',
              description: 'Leave the existing file and save the restored copy beside it.',
              testId: 'restore-policy-keep_both',
            },
            {
              value: 'skip',
              label: 'Skip existing files',
              description: 'Keep existing files and report them as skipped.',
              testId: 'restore-policy-skip',
            },
          ]}
        />
      </Modal>

      <Modal
        open={summary !== null}
        title="Restore finished"
        subtitle="Every restored file is decrypted and hash-checked in a temporary file before it is moved into place."
        onClose={() => setSummary(null)}
        size="lg"
        footer={
          <Button data-testid="restore-summary-close" onClick={() => setSummary(null)}>
            Done
          </Button>
        }
      >
        {summary && (
          <div className="restore-summary" data-testid="restore-summary">
            <div className="restore-summary__stats">
              <SummaryStat
                tone="ok"
                icon={<CheckCircle2 size={20} />}
                value={summary.restored.length}
                label="Restored"
              />
              <SummaryStat
                tone="skip"
                icon={<SkipForward size={20} />}
                value={summary.skipped.length}
                label="Skipped"
              />
              <SummaryStat
                tone="fail"
                icon={<ShieldAlert size={20} />}
                value={summary.failed.length}
                label="Failed"
              />
            </div>
            {summary.restored.length > 0 && (
              <div className="summary-section">
                <h4>Restored files</h4>
                {summary.restored.map((item) => (
                  <div key={`${item.fileId}-${item.path}`} className="summary-row summary-row--ok">
                    <CheckCircle2 size={15} />
                    <div>
                      <strong>{item.path}</strong>
                      <span>
                        {item.reusedExisting
                          ? 'Identical file was already there — left untouched'
                          : `Verified hash ${shortHash(item.contentHash)}`}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {summary.skipped.length > 0 && (
              <div className="summary-section">
                <h4>Skipped</h4>
                {summary.skipped.map((item, index) => (
                  <div key={`${item.path}-${index}`} className="summary-row summary-row--skip">
                    <SkipForward size={15} />
                    <div>
                      <strong>{item.path || 'Unnamed file'}</strong>
                      <span>{item.reason}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {summary.failed.length > 0 && (
              <div className="summary-section">
                <h4>Failed — nothing damaged was left behind</h4>
                {summary.failed.map((item, index) => (
                  <div key={`${item.path}-${index}`} className="summary-row summary-row--fail">
                    <AlertTriangle size={15} />
                    <div>
                      <strong>{item.path || 'Unnamed file'}</strong>
                      <span>{item.reason}</span>
                      {item.previousVersionId && (
                        <Button
                          variant="secondary"
                          size="sm"
                          data-testid="restore-previous-version"
                          icon={<RotateCcw size={14} />}
                          onClick={() => restorePrevious(item)}
                        >
                          Restore previous version instead
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
