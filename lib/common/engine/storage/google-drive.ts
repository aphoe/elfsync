import { randomBytes } from 'node:crypto';
import { GoogleOAuthError, googleOAuthErrorToStorageError } from './google-oauth';
import {
  StorageError,
  normalizeStoragePath,
  normalizeStoragePrefix,
  type PutOptions,
  type RootInfo,
  type StorageAdapter,
  type StorageChangesResult,
  type StorageObject,
} from './types';

export interface GoogleDriveTokenProvider {
  getAccessToken(): Promise<string>;
  forceRefresh?(): Promise<string>;
}

export interface GoogleDriveAdapterOptions {
  tokenProvider: GoogleDriveTokenProvider;
  rootName?: string;
  fetchImpl?: typeof fetch;
  apiBase?: string;
  uploadBase?: string;
  /** For the real Drive test harness only. */
  clientId?: string;
}

interface DriveFile {
  id: string;
  name: string;
  mimeType?: string;
  size?: string;
  modifiedTime?: string;
  parents?: string[];
  trashed?: boolean;
  appProperties?: Record<string, string>;
}

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FILE_FIELDS = 'id,name,mimeType,size,modifiedTime,parents,trashed,appProperties';

function escapeQuery(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function retryAfterMs(response: Response): number | undefined {
  const header = response.headers.get('retry-after');
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}

export function mapGoogleError(status: number, bodyText: string, retryHeader?: number): StorageError {
  let reason = '';
  let message = bodyText;
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: string; status?: string; errors?: Array<{ reason?: string; message?: string }> };
    };
    reason = parsed.error?.errors?.[0]?.reason ?? '';
    message = parsed.error?.message ?? bodyText;
  } catch {
    // keep raw body as message
  }
  const lower = `${reason} ${message}`.toLowerCase();
  if (status === 401) return new StorageError('unauthorized', 'Google sign-in is required again', { status });
  if (status === 403) {
    if (
      lower.includes('storagequotaexceeded') ||
      lower.includes('storage quota') ||
      lower.includes('quota exceeded for quota metric') && lower.includes('drive')
    ) {
      // Only storage quota is "full"; rate quota falls through to rate_limited.
      if (lower.includes('storagequotaexceeded') || lower.includes('storage quota')) {
        return new StorageError('full', 'Google Drive storage is full', { status });
      }
    }
    if (
      reason === 'userRateLimitExceeded' ||
      reason === 'rateLimitExceeded' ||
      reason === 'sharingRateLimitExceeded' ||
      lower.includes('rate limit') ||
      lower.includes('quota')
    ) {
      return new StorageError('rate_limited', 'Google Drive rate limited the request', {
        status,
        retryAfterMs: retryHeader,
      });
    }
    return new StorageError('unauthorized', 'Google Drive denied access; sign in again', { status });
  }
  if (status === 404) return new StorageError('not_found', 'Google Drive item was not found', { status });
  if (status === 409 || status === 412) return new StorageError('conflict', 'Google Drive conflict', { status });
  if (status === 429) {
    return new StorageError('rate_limited', 'Google Drive rate limited the request', {
      status,
      retryAfterMs: retryHeader,
    });
  }
  if (status >= 500) {
    return new StorageError('offline', `Google Drive server error (${status})`, { status });
  }
  if (status === 400) return new StorageError('invalid', `Google Drive rejected the request: ${message}`, { status });
  return new StorageError('unknown', `Google Drive error (${status}): ${message}`, { status });
}

function isNetworkError(error: unknown): boolean {
  if (error instanceof StorageError) return false;
  const message = error instanceof Error ? error.message : String(error);
  return /fetch failed|network|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket/i.test(message);
}

/**
 * Google Drive adapter (Drive API v3, drive.file scope). Google-specific
 * errors, IDs, MIME types and REST calls exist only in this file and the
 * OAuth helper. The engine sees opaque storage IDs and common StorageErrors.
 */
export class GoogleDriveAdapter implements StorageAdapter {
  readonly kind = 'google-drive';
  readonly capabilities = { move: true, changes: false } as const;
  private readonly tokenProvider: GoogleDriveTokenProvider;
  private rootName: string;
  private readonly fetchImpl: typeof fetch;
  private readonly apiBase: string;
  private readonly uploadBase: string;
  private readonly clientId?: string;
  private rootId: string | null = null;
  private folderCache = new Map<string, string>();

  constructor(options: GoogleDriveAdapterOptions) {
    this.tokenProvider = options.tokenProvider;
    this.rootName = options.rootName ?? 'ElfSync';
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.apiBase = options.apiBase ?? 'https://www.googleapis.com';
    this.uploadBase = options.uploadBase ?? 'https://www.googleapis.com';
    this.clientId = options.clientId;
  }

  setRootName(name: string): void {
    const trimmed = String(name ?? '').trim();
    if (!trimmed) return;
    this.rootName = trimmed;
    this.rootId = null;
    this.folderCache.clear();
  }

  private async authorize(force = false): Promise<string> {
    try {
      if (force && this.tokenProvider.forceRefresh) return await this.tokenProvider.forceRefresh();
      return await this.tokenProvider.getAccessToken();
    } catch (error) {
      throw googleOAuthErrorToStorageError(error);
    }
  }

  private async request(
    url: string,
    init: RequestInit = {},
    options: { allowRetry?: boolean; treat404AsNull?: boolean } = {},
  ): Promise<Response | null> {
    let token = await this.authorize();
    const doFetch = async (bearer: string): Promise<Response> => {
      try {
        return await this.fetchImpl(url, {
          ...init,
          headers: {
            ...(init.headers as Record<string, string> | undefined),
            Authorization: `Bearer ${bearer}`,
          },
        });
      } catch (error) {
        if (error instanceof GoogleOAuthError) throw googleOAuthErrorToStorageError(error);
        if (isNetworkError(error)) {
          throw new StorageError('offline', 'Could not reach Google Drive', { cause: error });
        }
        throw new StorageError('offline', error instanceof Error ? error.message : 'Network error', {
          cause: error,
        });
      }
    };
    let response = await doFetch(token);
    if (response.status === 401 && options.allowRetry !== false) {
      token = await this.authorize(true);
      response = await doFetch(token);
    }
    if (options.treat404AsNull && response.status === 404) return null;
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw mapGoogleError(response.status, body, retryAfterMs(response));
    }
    return response;
  }

  private async json<T>(response: Response | null): Promise<T> {
    if (!response) throw new StorageError('not_found', 'Google Drive item was not found');
    try {
      return (await response.json()) as T;
    } catch {
      throw new StorageError('unknown', 'Google Drive returned invalid JSON');
    }
  }

  private toObject(file: DriveFile, storedPath: string): StorageObject {
    return {
      id: file.id,
      path: storedPath,
      size: Number(file.size ?? 0),
      modifiedTime: file.modifiedTime ?? new Date().toISOString(),
      ...(file.appProperties?.elfsyncEtag ? { etag: file.appProperties.elfsyncEtag } : {}),
    };
  }

  private async findRoot(trashed = false): Promise<DriveFile | null> {
    const q = [
      `name = '${escapeQuery(this.rootName)}'`,
      `mimeType = '${FOLDER_MIME}'`,
      `trashed = ${trashed ? 'true' : 'false'}`,
      "'root' in parents",
      "appProperties has { key='elfsyncRoot' and value='1' }",
    ].join(' and ');
    const url = new URL('/drive/v3/files', this.apiBase);
    url.searchParams.set('q', q);
    url.searchParams.set('fields', `files(${FILE_FIELDS})`);
    url.searchParams.set('pageSize', '10');
    url.searchParams.set('spaces', 'drive');
    const response = await this.request(url.toString(), { method: 'GET' });
    const data = await this.json<{ files?: DriveFile[] }>(response);
    return data.files?.[0] ?? null;
  }

  private async createFolder(name: string, parentId: string, appProperties: Record<string, string>): Promise<DriveFile> {
    const response = await this.request(
      `${this.apiBase}/drive/v3/files?fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          name,
          mimeType: FOLDER_MIME,
          parents: [parentId],
          appProperties,
        }),
      },
    );
    return this.json<DriveFile>(response);
  }

  private async getRootId(): Promise<string> {
    if (this.rootId) return this.rootId;
    const found = await this.findRoot();
    if (!found) throw new StorageError('not_found', 'The ElfSync folder was not found in Google Drive');
    this.rootId = found.id;
    this.folderCache.set('', found.id);
    return found.id;
  }

  async ensureRoot(): Promise<RootInfo> {
    const found = await this.findRoot(false);
    if (found) {
      this.rootId = found.id;
      this.folderCache = new Map([['', found.id]]);
      return { id: found.id, path: found.name };
    }
    const trashed = await this.findRoot(true);
    if (trashed) {
      this.rootId = trashed.id;
      throw new StorageError('not_found', 'The ElfSync folder is in the Drive trash');
    }
    const created = await this.createFolder(this.rootName, 'root', {
      elfsyncRoot: '1',
      ...(this.clientId ? { elfsyncClientId: this.clientId } : {}),
    });
    this.rootId = created.id;
    this.folderCache = new Map([['', created.id]]);
    return { id: created.id, path: this.rootName };
  }

  async rootStatus(): Promise<'ok' | 'trashed' | 'missing'> {
    if (this.rootId) {
      const response = await this.request(
        `${this.apiBase}/drive/v3/files/${encodeURIComponent(this.rootId)}?fields=id,name,trashed`,
        { method: 'GET' },
        { treat404AsNull: true },
      );
      if (!response) {
        this.rootId = null;
        this.folderCache.clear();
        return 'missing';
      }
      const file = await this.json<DriveFile>(response);
      return file.trashed ? 'trashed' : 'ok';
    }
    const found = await this.findRoot(false);
    if (found) {
      this.rootId = found.id;
      this.folderCache = new Map([['', found.id]]);
      return 'ok';
    }
    const trashed = await this.findRoot(true);
    if (trashed) {
      this.rootId = trashed.id;
      return 'trashed';
    }
    return 'missing';
  }

  async restoreRootFromTrash(): Promise<void> {
    let rootId = this.rootId;
    if (!rootId) {
      const active = await this.findRoot(false);
      if (active) {
        rootId = active.id;
      } else {
        const trashed = await this.findRoot(true);
        if (!trashed) throw new StorageError('not_found', 'The ElfSync folder no longer exists in Drive');
        rootId = trashed.id;
      }
      this.rootId = rootId;
    }
    const id = rootId;
    await this.request(
      `${this.apiBase}/drive/v3/files/${encodeURIComponent(id)}?fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ trashed: false }),
      },
    );
    this.folderCache = new Map([['', id]]);
  }

  private async assertRootActive(): Promise<string> {
    const status = await this.rootStatus();
    if (status !== 'ok') {
      throw new StorageError('not_found', 'The ElfSync folder is missing or in the Drive trash');
    }
    return this.getRootId();
  }

  private async findChild(parentId: string, name: string, mimeType?: string): Promise<DriveFile | null> {
    const clauses = [
      `name = '${escapeQuery(name)}'`,
      `'${escapeQuery(parentId)}' in parents`,
      'trashed = false',
    ];
    if (mimeType) clauses.push(`mimeType = '${mimeType}'`);
    const url = new URL('/drive/v3/files', this.apiBase);
    url.searchParams.set('q', clauses.join(' and '));
    url.searchParams.set('fields', `files(${FILE_FIELDS})`);
    url.searchParams.set('pageSize', '10');
    const response = await this.request(url.toString(), { method: 'GET' });
    const data = await this.json<{ files?: DriveFile[] }>(response);
    return data.files?.[0] ?? null;
  }

  private async ensureFolderPath(relativeDir: string): Promise<string> {
    const rootId = await this.getRootId();
    if (!relativeDir) return rootId;
    const cached = this.folderCache.get(relativeDir);
    if (cached) return cached;
    const segments = relativeDir.split('/');
    let parentId = rootId;
    let currentPath = '';
    for (const segment of segments) {
      currentPath = currentPath ? `${currentPath}/${segment}` : segment;
      const cachedChild = this.folderCache.get(currentPath);
      if (cachedChild) {
        parentId = cachedChild;
        continue;
      }
      const existing = await this.findChild(parentId, segment, FOLDER_MIME);
      if (existing) {
        parentId = existing.id;
      } else {
        const created = await this.createFolder(segment, parentId, { elfsyncPath: currentPath });
        parentId = created.id;
      }
      this.folderCache.set(currentPath, parentId);
    }
    return parentId;
  }

  async put(storedPath: string, data: Uint8Array, options: PutOptions = {}): Promise<StorageObject> {
    const validPath = normalizeStoragePath(storedPath);
    await this.assertRootActive();
    const segments = validPath.split('/');
    const name = segments.pop()!;
    const parentId = await this.ensureFolderPath(segments.join('/'));

    if (options.replace) {
      const existing = await this.findChild(parentId, name);
      if (existing) {
        const response = await this.request(
          `${this.uploadBase}/upload/drive/v3/files/${encodeURIComponent(existing.id)}?uploadType=media&fields=${encodeURIComponent(FILE_FIELDS)}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/octet-stream' },
            body: data as unknown as BodyInit,
          },
        );
        const updated = await this.json<DriveFile>(response);
        return this.toObject(updated, validPath);
      }
    }

    const boundary = `elfsync_${randomBytes(12).toString('hex')}`;
    const metadata = JSON.stringify({
      name,
      parents: [parentId],
      appProperties: { elfsyncPath: validPath },
    });
    const encoder = new TextEncoder();
    const head = encoder.encode(
      `--${boundary}\r\nContent-Type: application/json; charset=utf-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`,
    );
    const tail = encoder.encode(`\r\n--${boundary}--`);
    const body = new Uint8Array(head.length + data.length + tail.length);
    body.set(head, 0);
    body.set(data, head.length);
    body.set(tail, head.length + data.length);

    const response = await this.request(
      `${this.uploadBase}/upload/drive/v3/files?uploadType=multipart&fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body,
      },
    );
    const created = await this.json<DriveFile>(response);
    return this.toObject(created, validPath);
  }

  async get(id: string): Promise<Uint8Array> {
    const response = await this.request(
      `${this.apiBase}/drive/v3/files/${encodeURIComponent(id)}?alt=media`,
      { method: 'GET' },
    );
    if (!response) throw new StorageError('not_found', 'Google Drive item was not found');
    return new Uint8Array(await response.arrayBuffer());
  }

  async list(prefix = ''): Promise<StorageObject[]> {
    const validPrefix = normalizeStoragePrefix(prefix);
    const rootId = await this.assertRootActive();
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const url = new URL('/drive/v3/files', this.apiBase);
      url.searchParams.set('q', 'trashed = false');
      url.searchParams.set('fields', `nextPageToken,files(${FILE_FIELDS})`);
      url.searchParams.set('pageSize', '1000');
      url.searchParams.set('spaces', 'drive');
      if (pageToken) url.searchParams.set('pageToken', pageToken);
      const response = await this.request(url.toString(), { method: 'GET' });
      const data = await this.json<{ files?: DriveFile[]; nextPageToken?: string }>(response);
      files.push(...(data.files ?? []));
      pageToken = data.nextPageToken;
    } while (pageToken);

    const byId = new Map(files.map((file) => [file.id, file]));
    const pathCache = new Map<string, string | null>([[rootId, '']]);
    const itemPath = (id: string, seen = new Set<string>()): string | null => {
      if (pathCache.has(id)) return pathCache.get(id) ?? null;
      if (seen.has(id)) {
        pathCache.set(id, null);
        return null;
      }
      seen.add(id);
      const meta = byId.get(id);
      if (!meta) {
        pathCache.set(id, null);
        return null;
      }
      const parentId = meta.parents?.[0];
      if (!parentId) {
        pathCache.set(id, null);
        return null;
      }
      const parentPath = itemPath(parentId, seen);
      if (parentPath === null) {
        pathCache.set(id, null);
        return null;
      }
      const result = parentPath ? `${parentPath}/${meta.name}` : meta.name;
      pathCache.set(id, result);
      return result;
    };

    const results: StorageObject[] = [];
    for (const file of files) {
      if (file.id === rootId) continue;
      if (file.mimeType === FOLDER_MIME) continue;
      const storedPath = itemPath(file.id);
      if (!storedPath) continue;
      if (validPrefix && !storedPath.startsWith(validPrefix)) continue;
      results.push(this.toObject(file, storedPath));
    }
    results.sort((a, b) => a.path.localeCompare(b.path) || a.modifiedTime.localeCompare(b.modifiedTime));
    return results;
  }

  async move(id: string, newPath: string): Promise<StorageObject> {
    const validPath = normalizeStoragePath(newPath);
    await this.assertRootActive();
    const metaResponse = await this.request(
      `${this.apiBase}/drive/v3/files/${encodeURIComponent(id)}?fields=${encodeURIComponent(FILE_FIELDS)}`,
      { method: 'GET' },
      { treat404AsNull: true },
    );
    if (!metaResponse) throw new StorageError('not_found', 'Google Drive item was not found');
    const meta = await this.json<DriveFile>(metaResponse);
    const segments = validPath.split('/');
    const name = segments.pop()!;
    const parentId = await this.ensureFolderPath(segments.join('/'));
    const oldParents = (meta.parents ?? []).join(',');
    const url = new URL(`/drive/v3/files/${encodeURIComponent(id)}`, this.apiBase);
    url.searchParams.set('addParents', parentId);
    if (oldParents) url.searchParams.set('removeParents', oldParents);
    url.searchParams.set('fields', FILE_FIELDS);
    const response = await this.request(url.toString(), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ name }),
    });
    const updated = await this.json<DriveFile>(response);
    return this.toObject(updated, validPath);
  }

  async delete(id: string): Promise<void> {
    await this.assertRootActive();
    const response = await this.request(
      `${this.apiBase}/drive/v3/files/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
      { treat404AsNull: true },
    );
    if (!response) throw new StorageError('not_found', 'Google Drive item was not found');
  }

  async changes(_cursor?: string): Promise<StorageChangesResult> {
    void _cursor;
    throw new StorageError('unsupported', 'Google Drive with drive.file compares listings instead of reporting changes');
  }

  /** Test harness helpers; they only touch the folder this adapter owns. */
  async trashRootForTest(): Promise<void> {
    const rootId = await this.getRootId();
    await this.request(
      `${this.apiBase}/drive/v3/files/${encodeURIComponent(rootId)}?fields=${encodeURIComponent(FILE_FIELDS)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ trashed: true }),
      },
    );
  }

  async deleteRootForTest(): Promise<void> {
    const status = await this.rootStatus();
    if (status === 'missing') return;
    const rootId = await this.getRootId();
    const listed = await this.list();
    for (const object of listed) {
      await this.delete(object.id).catch(() => undefined);
    }
    await this.request(
      `${this.apiBase}/drive/v3/files/${encodeURIComponent(rootId)}`,
      { method: 'DELETE' },
      { treat404AsNull: true },
    );
    this.rootId = null;
    this.folderCache.clear();
  }
}
