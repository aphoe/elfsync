import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { StorageError } from './types';

export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';

export interface GoogleClientConfig {
  clientId: string;
  clientSecret?: string;
  projectId?: string;
  redirectUris?: string[];
}

export interface GoogleTokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scope?: string;
  tokenType?: string;
  email?: string;
  name?: string;
}

export interface GoogleTokenStore {
  load(): Promise<GoogleTokenSet | null>;
  save(tokens: GoogleTokenSet): Promise<void>;
  clear(): Promise<void>;
}

export interface GoogleOAuthOptions {
  client: GoogleClientConfig;
  openExternal: (url: string) => Promise<void>;
  tokenStore?: GoogleTokenStore;
  fetchImpl?: typeof fetch;
  now?: () => number;
  signInTimeoutMs?: number;
}

export class GoogleOAuthError extends Error {
  readonly code:
    | 'not_configured'
    | 'access_denied'
    | 'unauthorized'
    | 'state_mismatch'
    | 'timeout'
    | 'token_exchange_failed'
    | 'network';

  constructor(code: GoogleOAuthError['code'], message: string) {
    super(message);
    this.name = 'GoogleOAuthError';
    this.code = code;
  }
}

/** Parse either a Google-downloaded client JSON or a flat client ID/secret object. */
export function parseGoogleClientConfig(input: unknown): GoogleClientConfig {
  if (!input || typeof input !== 'object') {
    throw new GoogleOAuthError('not_configured', 'google-client.json is not a JSON object');
  }
  const anyInput = input as Record<string, unknown>;
  const installed = (anyInput.installed ?? anyInput.web) as Record<string, unknown> | undefined;
  const source = installed ?? anyInput;
  const clientId = (source.client_id ?? source.clientId) as string | undefined;
  const clientSecret = (source.client_secret ?? source.clientSecret) as string | undefined;
  const projectId = (source.project_id ?? source.projectId) as string | undefined;
  const redirectUris = (source.redirect_uris ?? source.redirectUris) as string[] | undefined;
  if (!clientId || typeof clientId !== 'string') {
    throw new GoogleOAuthError('not_configured', 'google-client.json is missing client_id / clientId');
  }
  return {
    clientId,
    ...(clientSecret ? { clientSecret } : {}),
    ...(projectId ? { projectId } : {}),
    ...(redirectUris ? { redirectUris } : {}),
  };
}

export async function loadGoogleClientConfig(filePath: string): Promise<GoogleClientConfig> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    throw new GoogleOAuthError('not_configured', `Could not read Google client config at ${filePath}`);
  }
  return parseGoogleClientConfig(parsed);
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function decodeIdTokenClaims(idToken: string | undefined): { email?: string; name?: string } {
  if (!idToken) return {};
  try {
    const parts = idToken.split('.');
    if (parts.length < 2) return {};
    const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as {
      email?: string;
      name?: string;
    };
    return {
      ...(typeof payload.email === 'string' ? { email: payload.email } : {}),
      ...(typeof payload.name === 'string' ? { name: payload.name } : {}),
    };
  } catch {
    return {};
  }
}

/**
 * OAuth for installed apps: system browser, loopback 127.0.0.1 redirect, PKCE
 * S256, offline access and the non-sensitive drive.file scope only.
 */
export class GoogleOAuth {
  private readonly client: GoogleClientConfig;
  private readonly openExternal: (url: string) => Promise<void>;
  private readonly tokenStore?: GoogleTokenStore;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly signInTimeoutMs: number;
  private tokens: GoogleTokenSet | null = null;

  constructor(options: GoogleOAuthOptions) {
    this.client = options.client;
    this.openExternal = options.openExternal;
    this.tokenStore = options.tokenStore;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => Date.now());
    this.signInTimeoutMs = options.signInTimeoutMs ?? 5 * 60 * 1000;
  }

  private async loadStored(): Promise<GoogleTokenSet | null> {
    if (this.tokens) return this.tokens;
    if (this.tokenStore) {
      this.tokens = await this.tokenStore.load();
      return this.tokens;
    }
    return null;
  }

  private async saveTokens(tokens: GoogleTokenSet): Promise<void> {
    this.tokens = tokens;
    if (this.tokenStore) await this.tokenStore.save(tokens);
  }

  hasStoredSession(): boolean {
    return this.tokens !== null;
  }

  async getSession(): Promise<GoogleTokenSet | null> {
    return this.loadStored();
  }

  async signIn(): Promise<GoogleTokenSet> {
    const { verifier, challenge } = createPkcePair();
    const state = randomBytes(24).toString('base64url');
    const server: Server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address() as AddressInfo;
    const redirectUri = `http://127.0.0.1:${address.port}`;

    const authUrl = new URL(GOOGLE_AUTH_ENDPOINT);
    authUrl.searchParams.set('client_id', this.client.clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', DRIVE_FILE_SCOPE);
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('include_granted_scopes', 'true');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');

    const callback = new Promise<{ code: string }>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new GoogleOAuthError('timeout', 'Google sign-in timed out'));
      }, this.signInTimeoutMs);
      timer.unref?.();
      server.on('request', (req, res) => {
        try {
          const url = new URL(req.url ?? '/', redirectUri);
          if (url.pathname !== '/') {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
          const returnedState = url.searchParams.get('state');
          const error = url.searchParams.get('error');
          const code = url.searchParams.get('code');
          if (error) {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<h1>ElfSync sign-in was cancelled</h1><p>You can close this tab and return to ElfSync.</p>');
            clearTimeout(timer);
            reject(new GoogleOAuthError('access_denied', 'Google sign-in was cancelled or denied'));
            return;
          }
          if (!returnedState || returnedState !== state) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<h1>Sign-in state did not match</h1><p>Return to ElfSync and try again.</p>');
            clearTimeout(timer);
            reject(new GoogleOAuthError('state_mismatch', 'Google sign-in state did not match'));
            return;
          }
          if (!code) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<h1>Missing authorization code</h1>');
            clearTimeout(timer);
            reject(new GoogleOAuthError('token_exchange_failed', 'Google did not return an authorization code'));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(
            '<h1>ElfSync is signed in</h1><p>You can close this tab and return to ElfSync.</p><script>window.close()</script>',
          );
          clearTimeout(timer);
          resolve({ code });
        } catch {
          res.writeHead(400);
          res.end('Bad request');
        }
      });
    });

    try {
      await this.openExternal(authUrl.toString());
      const { code } = await callback;
      const tokens = await this.exchangeCode(code, verifier, redirectUri);
      await this.saveTokens(tokens);
      return tokens;
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  private async exchangeCode(
    code: string,
    codeVerifier: string,
    redirectUri: string,
  ): Promise<GoogleTokenSet> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      client_id: this.client.clientId,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    });
    if (this.client.clientSecret) body.set('client_secret', this.client.clientSecret);
    return this.tokenRequest(body, 'token_exchange_failed');
  }

  private async refresh(refreshToken: string): Promise<GoogleTokenSet> {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.client.clientId,
    });
    if (this.client.clientSecret) body.set('client_secret', this.client.clientSecret);
    try {
      return await this.tokenRequest(body, 'unauthorized');
    } catch (error) {
      if (error instanceof GoogleOAuthError && error.code === 'unauthorized') {
        throw error;
      }
      throw error;
    }
  }

  private async tokenRequest(
    body: URLSearchParams,
    failureCode: GoogleOAuthError['code'],
  ): Promise<GoogleTokenSet> {
    let response: Response;
    try {
      response = await this.fetchImpl(GOOGLE_TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
    } catch {
      throw new GoogleOAuthError('network', 'Could not reach Google sign-in');
    }
    let payload: Record<string, unknown> = {};
    try {
      payload = (await response.json()) as Record<string, unknown>;
    } catch {
      payload = {};
    }
    if (!response.ok) {
      const errorCode = String(payload.error ?? '');
      if (errorCode === 'invalid_grant' || response.status === 400 || response.status === 401) {
        throw new GoogleOAuthError(
          errorCode === 'invalid_grant' || failureCode === 'unauthorized' ? 'unauthorized' : failureCode,
          errorCode === 'invalid_grant'
            ? 'Google access was revoked or expired; sign in again'
            : `Google token request failed (${response.status})`,
        );
      }
      throw new GoogleOAuthError(failureCode, `Google token request failed (${response.status})`);
    }
    const accessToken = payload.access_token;
    if (typeof accessToken !== 'string') {
      throw new GoogleOAuthError(failureCode, 'Google token response had no access_token');
    }
    const expiresIn = Number(payload.expires_in ?? 3600);
    const claims = decodeIdTokenClaims(typeof payload.id_token === 'string' ? payload.id_token : undefined);
    const existing = this.tokens;
    const refreshToken =
      typeof payload.refresh_token === 'string' ? payload.refresh_token : existing?.refreshToken;
    return {
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
      expiresAt: this.now() + Math.max(60, expiresIn) * 1000,
      ...(typeof payload.scope === 'string' ? { scope: payload.scope } : {}),
      ...(typeof payload.token_type === 'string' ? { tokenType: payload.token_type } : {}),
      ...(claims.email || existing?.email ? { email: claims.email ?? existing?.email } : {}),
      ...(claims.name || existing?.name ? { name: claims.name ?? existing?.name } : {}),
    };
  }

  async getAccessToken(): Promise<string> {
    const stored = await this.loadStored();
    if (!stored) {
      throw new GoogleOAuthError('unauthorized', 'Not signed in to Google');
    }
    if (stored.accessToken && stored.expiresAt > this.now() + 60_000) {
      return stored.accessToken;
    }
    if (!stored.refreshToken) {
      throw new GoogleOAuthError('unauthorized', 'Google access expired and no refresh token is stored');
    }
    const refreshed = await this.refresh(stored.refreshToken);
    await this.saveTokens(refreshed);
    return refreshed.accessToken;
  }

  async forceRefresh(): Promise<string> {
    const stored = await this.loadStored();
    if (!stored?.refreshToken) {
      throw new GoogleOAuthError('unauthorized', 'Google access expired; sign in again');
    }
    const refreshed = await this.refresh(stored.refreshToken);
    await this.saveTokens(refreshed);
    return refreshed.accessToken;
  }

  async signOut(): Promise<void> {
    const stored = await this.loadStored();
    const token = stored?.refreshToken ?? stored?.accessToken;
    if (token) {
      try {
        await this.fetchImpl(GOOGLE_REVOKE_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token }).toString(),
        });
      } catch {
        // Local sign-out still succeeds if Google cannot be reached.
      }
    }
    this.tokens = null;
    if (this.tokenStore) await this.tokenStore.clear();
  }

  getTokens(): GoogleTokenSet | null {
    return this.tokens;
  }
}

export function googleOAuthErrorToStorageError(error: unknown): StorageError {
  if (error instanceof StorageError) return error;
  if (error instanceof GoogleOAuthError) {
    if (error.code === 'unauthorized' || error.code === 'access_denied') {
      return new StorageError('unauthorized', error.message);
    }
    if (error.code === 'network') return new StorageError('offline', error.message);
    if (error.code === 'not_configured') return new StorageError('unauthorized', error.message);
    return new StorageError('unauthorized', error.message);
  }
  return new StorageError('offline', error instanceof Error ? error.message : String(error));
}
