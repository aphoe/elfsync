import {
  AlertTriangle,
  CheckCircle2,
  CloudOff,
  GitMerge,
  History,
  Info,
  RotateCcw,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import type {
  ActivityEvent,
  EngineSnapshot,
} from '../../../../../packages/engine/src/types';
import { formatDateTime, formatTime } from '../format';

interface ActivityViewProps {
  snapshot: EngineSnapshot;
}

type Filter = 'all' | 'uploads' | 'restores' | 'conflicts' | 'errors';

const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'Everything' },
  { id: 'uploads', label: 'Uploads' },
  { id: 'restores', label: 'Restores' },
  { id: 'conflicts', label: 'Conflicts' },
  { id: 'errors', label: 'Errors & retries' },
];

function matchesFilter(event: ActivityEvent, filter: Filter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'uploads':
      return event.type === 'upload' || event.type === 'delete';
    case 'restores':
      return event.type === 'restore';
    case 'conflicts':
      return event.type === 'conflict' || event.type === 'merge';
    case 'errors':
      return event.level === 'error' || event.level === 'warn' || event.type === 'retry' || event.type === 'auth';
  }
}

function EventIcon({ event }: { event: ActivityEvent }): ReactNode {
  if (event.type === 'upload') return <UploadCloud size={17} />;
  if (event.type === 'delete') return <Trash2 size={17} />;
  if (event.type === 'restore') return <RotateCcw size={17} />;
  if (event.type === 'merge' || event.type === 'conflict') return <GitMerge size={17} />;
  if (event.type === 'retry') return <CloudOff size={17} />;
  if (event.type === 'auth') return <AlertTriangle size={17} />;
  if (event.type === 'error') return event.level === 'warn' ? <AlertTriangle size={17} /> : <AlertTriangle size={17} />;
  if (event.level === 'success') return <CheckCircle2 size={17} />;
  return <Info size={17} />;
}

export function ActivityView({ snapshot }: ActivityViewProps): ReactNode {
  const [filter, setFilter] = useState<Filter>('all');
  const events = useMemo(
    () => snapshot.activity.filter((event) => matchesFilter(event, filter)),
    [snapshot.activity, filter],
  );

  const counts = useMemo(() => {
    return {
      errors: snapshot.activity.filter(
        (event) => event.level === 'error' || event.level === 'warn' || event.type === 'retry',
      ).length,
    };
  }, [snapshot.activity]);

  return (
    <div className="view view--activity" data-testid="activity-view">
      <div className="activity-header">
        <div>
          <span className="eyebrow">Recent activity</span>
          <h2>Quietly working in the background</h2>
          <p>
            Uploads, restores, merges, retries and errors. Routine uploads are silent on Windows;
            keys and file contents never appear in logs or here.
          </p>
        </div>
        <div className="activity-header__badge">
          <History size={18} />
          <div>
            <strong>{snapshot.activity.length}</strong>
            <span>events kept</span>
          </div>
        </div>
      </div>

      <div className="filter-chips" role="tablist" aria-label="Activity filters">
        {FILTERS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={filter === entry.id}
            className={`filter-chip${filter === entry.id ? ' filter-chip--active' : ''}`}
            onClick={() => setFilter(entry.id)}
          >
            {entry.label}
            {entry.id === 'errors' && counts.errors > 0 && (
              <span className="filter-chip__count">{counts.errors}</span>
            )}
          </button>
        ))}
      </div>

      {events.length === 0 ? (
        <div className="empty-state">
          <span className="empty-state__art">
            <History size={32} />
          </span>
          <h3>No activity here yet</h3>
          <p>
            {filter === 'all'
              ? 'Add a file or folder, or use Back up now, and recent activity will appear here.'
              : 'Nothing matches this filter right now.'}
          </p>
        </div>
      ) : (
        <div className="activity-list" data-testid="activity-list">
          {events.map((event) => (
            <div
              key={event.id}
              className={`activity-row activity-row--${event.level} activity-row--${event.type}`}
              data-testid="activity-row"
            >
              <span className={`activity-row__icon activity-row__icon--${event.level}`}>
                <EventIcon event={event} />
              </span>
              <div className="activity-row__copy">
                <strong>{event.message}</strong>
                {event.relativePath && <span className="activity-row__path">{event.relativePath}</span>}
              </div>
              <div className="activity-row__time" title={formatDateTime(event.at)}>
                <span>{formatTime(event.at)}</span>
                <small>{relativeDay(event.at)}</small>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function relativeDay(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return 'Today';
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date);
}
