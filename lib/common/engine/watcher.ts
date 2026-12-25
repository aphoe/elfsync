import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import type { ItemRecord } from './types';

export interface ItemWatcherCallbacks {
  onFileEvent: (itemId: string, relativePath: string) => void;
  onItemReconcile: (itemId: string) => void;
  onRootMissing: (itemId: string) => void;
  onWatcherError: (itemId: string, error: unknown) => void;
}

/**
 * Watches one item. A folder is watched recursively; a single file is watched
 * through its parent directory so editors that save by replacing the file are
 * still observed as the same item.
 */
export class ItemWatcher {
  private readonly item: ItemRecord;
  private readonly localPath: string;
  private readonly callbacks: ItemWatcherCallbacks;
  private watcher: FSWatcher | null = null;
  private closed = false;

  constructor(item: ItemRecord, localPath: string, callbacks: ItemWatcherCallbacks) {
    this.item = item;
    this.localPath = path.resolve(localPath);
    this.callbacks = callbacks;
  }

  async start(): Promise<void> {
    if (this.watcher || this.closed) return;
    const isFileItem = this.item.type === 'file';
    const watchTarget = isFileItem ? path.dirname(this.localPath) : this.localPath;
    const targetComparable = this.comparable(this.localPath);
    const rootComparable = this.comparable(this.localPath);

    this.watcher = chokidar.watch(watchTarget, {
      ignoreInitial: true,
      followSymlinks: false,
      persistent: true,
      depth: isFileItem ? 0 : undefined,
      awaitWriteFinish: false,
    });

    const resolveRelative = (eventPath: string): string | null => {
      const absolute = path.resolve(eventPath);
      if (isFileItem) {
        if (this.comparable(absolute) !== targetComparable) return null;
        return path.basename(this.localPath);
      }
      const relative = path.relative(this.localPath, absolute);
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
        if (this.comparable(absolute) === rootComparable) return '';
        return null;
      }
      return relative.replace(/\\/g, '/');
    };

    const fileHandler = (eventPath: string): void => {
      const relative = resolveRelative(eventPath);
      if (relative === null || relative === '') return;
      this.callbacks.onFileEvent(this.item.id, relative);
    };

    this.watcher
      .on('add', fileHandler)
      .on('change', fileHandler)
      .on('unlink', fileHandler)
      .on('addDir', (eventPath: string) => {
        const relative = resolveRelative(eventPath);
        if (relative === null) return;
        if (relative === '' && this.item.type === 'folder') {
          this.callbacks.onItemReconcile(this.item.id);
        }
      })
      .on('unlinkDir', (eventPath: string) => {
        const absolute = path.resolve(eventPath);
        if (this.comparable(absolute) === rootComparable) {
          this.callbacks.onRootMissing(this.item.id);
        } else {
          this.callbacks.onItemReconcile(this.item.id);
        }
      })
      .on('error', (error: unknown) => {
        this.callbacks.onWatcherError(this.item.id, error);
      });
  }

  async close(): Promise<void> {
    this.closed = true;
    const current = this.watcher;
    this.watcher = null;
    if (current) {
      await current.close().catch(() => undefined);
    }
  }

  private comparable(value: string): string {
    const resolved = path.resolve(value).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }
}
