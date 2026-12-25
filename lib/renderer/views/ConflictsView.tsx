import {
  ArrowRight,
  Check,
  FileWarning,
  GitCompare,
  GitMerge,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type {
  ConflictDetail,
  EngineSnapshot,
} from '../../common/engine/types';
import { errorText, invoke } from '../api';
import { Pill } from '../components/data-display';
import {
  BigLoading,
  Callout,
  EmptyState,
  InlineMessage,
  Spinner,
  type ToastItem,
} from '../components/feedback';
import { Button } from '../components/forms';
import { Modal } from '../components/layout';
import { basename, formatDateTime } from '../format';

interface ConflictsViewProps {
  snapshot: EngineSnapshot;
  showToast: (toast: Omit<ToastItem, 'id'>) => void;
  refreshSnapshot: () => Promise<void>;
}

export function ConflictsView({
  snapshot,
  showToast,
  refreshSnapshot,
}: ConflictsViewProps): ReactNode {
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<ConflictDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [resultText, setResultText] = useState('');
  const [saving, setSaving] = useState(false);

  const checkNow = async (): Promise<void> => {
    setBusy(true);
    try {
      await invoke('pollRemote');
      await refreshSnapshot();
    } catch (err) {
      showToast({ tone: 'error', title: 'Could not check for changes', body: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  const openMerge = async (conflictId: string): Promise<void> => {
    setDetailLoading(true);
    try {
      const next = await invoke<ConflictDetail>('getConflictDetail', { conflictId });
      setDetail(next);
      setResultText(next.ours.text ?? '');
    } catch (err) {
      showToast({ tone: 'error', title: 'Could not open the merge view', body: errorText(err) });
      await refreshSnapshot();
    } finally {
      setDetailLoading(false);
    }
  };

  const saveResolution = async (payload: {
    choice?: 'ours' | 'theirs' | 'merge' | 'delete';
    content?: string;
  }): Promise<void> => {
    if (!detail) return;
    if (payload.choice === 'merge' && !payload.content?.trim()) {
      showToast({ tone: 'warn', title: 'The result is empty', body: 'Pick a side or write the result before saving.' });
      return;
    }
    setSaving(true);
    try {
      await invoke('resolveConflict', { conflictId: detail.id, resolution: payload });
      setDetail(null);
      showToast({
        tone: 'success',
        title: 'Conflict resolved',
        body: 'A new version closes the conflict on every linked computer.',
      });
      await refreshSnapshot();
    } catch (err) {
      showToast({ tone: 'error', title: 'Could not save that resolution', body: errorText(err) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="view view--conflicts" data-testid="conflicts-view">
      <div className="conflict-toolbar">
        <div className="conflict-toolbar__copy">
          <span className="eyebrow">Sync mode</span>
          <h2>Decisions waiting for you</h2>
          <p>
            When two computers change the same lines, ElfSync never overwrites either copy and never
            writes conflict markers into your real file. Pick a side or write the merged result.
          </p>
        </div>
        <Button
          variant="secondary"
          data-testid="check-conflicts"
          disabled={busy}
          icon={busy ? <Spinner size={16} /> : <RefreshCw size={16} />}
          onClick={() => void checkNow()}
        >
          Check for changes now
        </Button>
      </div>

      {snapshot.conflicts.length === 0 ? (
        <EmptyState
          testId="conflicts-empty"
          className="empty-state--conflicts"
          artClassName="empty-state__art--mint"
          art={<GitMerge size={34} />}
          title="Nothing needs a decision"
          description="Clean text merges and copies of non-text files are handled automatically. If two computers edit the same lines, the file will appear here with a side-by-side merge view."
        />
      ) : (
        <div className="conflict-list">
          {snapshot.conflicts.map((conflict) => (
            <div key={conflict.id} className="conflict-card" data-testid="conflict-card">
              <span className="conflict-card__icon">
                <GitCompare size={22} />
              </span>
              <div className="conflict-card__copy">
                <div className="conflict-card__title">
                  <strong>{basename(conflict.relativePath)}</strong>
                  <Pill tone={conflict.kind === 'delete-edit' ? 'danger' : 'warn'}>
                    {conflict.kind === 'delete-edit' ? 'Edited vs deleted' : 'Same lines changed'}
                  </Pill>
                </div>
                <span className="conflict-card__path">{conflict.relativePath}</span>
                <span className="conflict-card__meta">
                  Other copy from {conflict.otherDeviceName} · {formatDateTime(conflict.createdAt)}
                </span>
              </div>
              <Button
                data-testid="open-merge"
                disabled={detailLoading}
                icon={detailLoading ? <Spinner size={16} /> : <GitMerge size={16} />}
                iconAfter={<ArrowRight size={15} />}
                onClick={() => void openMerge(conflict.id)}
              >
                Open merge view
              </Button>
            </div>
          ))}
        </div>
      )}

      <div className="info-strip">
        <span className="info-strip__icon">
          <GitMerge size={17} />
        </span>
        <div>
          <strong>How ElfSync resolves conflicts</strong>
          <span>
            Identical changes close themselves. Different-line text edits merge automatically and
            keep both originals in history. Non-text files keep both copies with a name like{' '}
            <code>budget (conflict from OFFICE-PC 2026-12-23).xlsx</code>.
          </span>
        </div>
      </div>

      <Modal
        open={detail !== null}
        title={detail ? `Merge view · ${basename(detail.relativePath)}` : 'Merge view'}
        subtitle={
          detail?.kind === 'delete-edit'
            ? 'One computer edited this file while another deleted it.'
            : 'Changes to the same lines. Choose one side or edit the result — conflict markers are never written to your real file.'
        }
        onClose={() => setDetail(null)}
        size="xl"
        footer={
          detail ? (
            detail.kind === 'delete-edit' ? (
              <>
                <Button
                  variant="danger-ghost"
                  data-testid="merge-delete"
                  disabled={saving}
                  icon={saving ? <Spinner size={16} /> : <Trash2 size={16} />}
                  onClick={() => void saveResolution({ choice: 'delete' })}
                >
                  Accept deletion
                </Button>
                <Button
                  data-testid="merge-keep-edited"
                  disabled={saving}
                  icon={saving ? <Spinner size={16} /> : <Check size={16} />}
                  onClick={() => void saveResolution({ choice: 'ours' })}
                >
                  Keep the edited file
                </Button>
              </>
            ) : (
              <>
                <Button variant="ghost" onClick={() => setDetail(null)}>
                  Cancel
                </Button>
                <Button
                  variant="secondary"
                  data-testid="merge-use-ours"
                  onClick={() => setResultText(detail.ours.text ?? '')}
                >
                  Use this computer
                </Button>
                <Button
                  variant="secondary"
                  data-testid="merge-use-theirs"
                  onClick={() => setResultText(detail.theirs.text ?? '')}
                >
                  Use {detail.otherDeviceName}
                </Button>
                <Button
                  data-testid="merge-save"
                  disabled={saving}
                  icon={saving ? <Spinner size={16} /> : <Check size={16} />}
                  onClick={() => void saveResolution({ choice: 'merge', content: resultText })}
                >
                  Save result
                </Button>
              </>
            )
          ) : undefined
        }
      >
        {detail && detail.kind === 'text' && (
          <div className="merge-view" data-testid="merge-view">
            <div className="merge-pane merge-pane--ours">
              <header className="merge-pane__header">
                <div>
                  <span className="eyebrow eyebrow--teal">This computer</span>
                  <strong>{detail.ours.deviceName}</strong>
                </div>
                <Pill tone="mint">{formatDateTime(detail.ours.createdAt)}</Pill>
              </header>
              <pre className="merge-pane__text" data-testid="merge-ours">
                {detail.ours.text}
              </pre>
              <footer className="merge-pane__footer">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setResultText(detail.ours.text ?? '')}
                >
                  Use this
                </Button>
              </footer>
            </div>
            <div className="merge-pane merge-pane--theirs">
              <header className="merge-pane__header">
                <div>
                  <span className="eyebrow eyebrow--teal">Other computer</span>
                  <strong>{detail.theirs.deviceName}</strong>
                </div>
                <Pill tone="neutral">{formatDateTime(detail.theirs.createdAt)}</Pill>
              </header>
              <pre className="merge-pane__text" data-testid="merge-theirs">
                {detail.theirs.text}
              </pre>
              <footer className="merge-pane__footer">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setResultText(detail.theirs.text ?? '')}
                >
                  Use this
                </Button>
              </footer>
            </div>
            <div className="merge-pane merge-pane--result">
              <header className="merge-pane__header">
                <div>
                  <span className="eyebrow eyebrow--teal">Result</span>
                  <strong>Edit freely, then save</strong>
                </div>
                <Pill tone="mint">Writes a new version</Pill>
              </header>
              <textarea
                className="merge-pane__textarea"
                data-testid="merge-result"
                value={resultText}
                onChange={(event) => setResultText(event.target.value)}
                spellCheck={false}
                aria-label="Merged result"
              />
              <footer className="merge-pane__footer merge-pane__footer--hint">
                Both original versions stay in history. Saving closes this conflict on every linked
                computer.
              </footer>
            </div>
          </div>
        )}
        {detail && detail.kind === 'delete-edit' && (
          <div className="delete-edit-view" data-testid="merge-delete-edit">
            <Callout
              tone="warn"
              icon={<FileWarning size={19} />}
              title="The edited version is kept while you decide"
            >
              {detail.ours.deviceName} edited this file. {detail.theirs.deviceName} deleted it.
              Nothing has been removed yet.
            </Callout>
            <div className="delete-edit-grid">
              <div className="merge-pane">
                <header className="merge-pane__header">
                  <div>
                    <span className="eyebrow eyebrow--teal">Edited copy</span>
                    <strong>{detail.ours.deviceName}</strong>
                  </div>
                </header>
                <pre className="merge-pane__text" data-testid="merge-ours">
                  {detail.ours.text}
                </pre>
              </div>
              <div className="merge-pane merge-pane--deleted">
                <header className="merge-pane__header">
                  <div>
                    <span className="eyebrow eyebrow--teal">Deletion</span>
                    <strong>{detail.theirs.deviceName}</strong>
                  </div>
                </header>
                <div className="merge-pane__deleted">
                  <Trash2 size={34} />
                  <strong>File deleted on this computer</strong>
                  <span>
                    Keep the edited version to keep syncing the file, or accept the deletion to
                    remove it everywhere.
                  </span>
                </div>
              </div>
            </div>
          </div>
        )}
        {detailLoading && <BigLoading size={24}>Loading both versions…</BigLoading>}
        {!detail && detailLoading === false && (
          <InlineMessage>
            <X size={16} /> This conflict is no longer open.
          </InlineMessage>
        )}
      </Modal>
    </div>
  );
}
