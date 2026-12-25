import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';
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

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Styled page shown in the browser tab after the loopback sign-in redirect. */
export function buildOAuthResultPage(
  kind: 'success' | 'cancelled' | 'error',
  title: string,
  message: string,
): string {
  const safeTitle = escapeHtml(title);
  const safeMessage = escapeHtml(message);
  const accent = kind === 'success' ? '#1C7573' : kind === 'cancelled' ? '#C98500' : '#C24B4B';
  const symbol = kind === 'success' ? '✓' : '!';
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${safeTitle}</title>
    <style>
      :root { color-scheme: light; }
      html, body { height: 100%; margin: 0; }
      body {
        font-family: 'Segoe UI Variable', 'Segoe UI', system-ui, -apple-system, sans-serif;
        color: #112F36;
        background:
          radial-gradient(circle at 50% 35%, rgba(112, 221, 205, 0.34), transparent 46%),
          linear-gradient(180deg, #F4FCFB 0%, #EFF9F8 100%);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 28px;
        box-sizing: border-box;
        -webkit-font-smoothing: antialiased;
      }
      .card {
        width: min(460px, 100%);
        background: #FFFFFF;
        border: 1px solid rgba(17, 47, 54, 0.08);
        border-radius: 5px;
        padding: 42px 36px;
        box-shadow: 0 24px 70px rgba(17, 47, 54, 0.14);
        text-align: center;
      }
      .mark {
        width: 76px;
        height: 76px;
        margin: 0 auto 20px;
        border-radius: 5px;
        background: ${accent};
        color: #FFFFFF;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 38px;
        font-weight: 700;
        line-height: 1;
      }
      h1 {
        margin: 0 0 10px;
        color: #112F36;
        font-size: 28px;
        line-height: 1.15;
        letter-spacing: -0.03em;
      }
      p {
        margin: 0;
        color: #5B777D;
        font-size: 14px;
        line-height: 1.55;
      }
      .brand {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        margin-top: 26px;
        color: #1C7573;
        font-size: 13px;
        font-weight: 700;
        letter-spacing: -0.01em;
      }
      .brand span {
        width: 9px;
        height: 9px;
        border-radius: 50%;
        background: #70DDCD;
        display: inline-block;
      }
    </style>
  </head>
  <body>
    <main class="card" data-testid="oauth-result-page" role="status">
      <div class="mark" aria-hidden="true">${symbol}</div>
      <h1>${safeTitle}</h1>
      <p>${safeMessage}</p>
      <div class="brand"><span></span>ElfSync</div>
    </main>
  </body>
</html>
`;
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

function sendOAuthPage(response: ServerResponse, status: number, html: string): Promise<void> {
  return new Promise((resolve) => {
    if (response.writableEnded || response.destroyed) {
      resolve();
      return;
    }
    response.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'close',
    });
    response.end(html, () => resolve());
  });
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

    const callback = new Promise<{ code: string; response: ServerResponse }>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new GoogleOAuthError('timeout', 'Google sign-in timed out'));
      }, this.signInTimeoutMs);
      timer.unref?.();
      server.on('request', (req, res) => {
        try {
          const url = new URL(req.url ?? '/', redirectUri);
          if (url.pathname !== '/') {
            res.writeHead(404, { Connection: 'close' });
            res.end('Not found');
            return;
          }
          const returnedState = url.searchParams.get('state');
          const error = url.searchParams.get('error');
          const code = url.searchParams.get('code');
          const failWithPage = (
            status: number,
            oauthError: GoogleOAuthError,
            kind: 'cancelled' | 'error',
            title: string,
            message: string,
          ): void => {
            clearTimeout(timer);
            void sendOAuthPage(res, status, buildOAuthResultPage(kind, title, message)).finally(() => {
              reject(oauthError);
            });
          };
          if (error) {
            failWithPage(
              200,
              new GoogleOAuthError('access_denied', 'Google sign-in was cancelled or denied'),
              'cancelled',
              'Sign-in cancelled',
              'You can close this tab and return to ElfSync.',
            );
            return;
          }
          if (!returnedState || returnedState !== state) {
            failWithPage(
              400,
              new GoogleOAuthError('state_mismatch', 'Google sign-in state did not match'),
              'error',
              'Sign-in state did not match',
              'Return to ElfSync and try again.',
            );
            return;
          }
          if (!code) {
            failWithPage(
              400,
              new GoogleOAuthError('token_exchange_failed', 'Google did not return an authorization code'),
              'error',
              'Missing authorization code',
              'Return to ElfSync and try again.',
            );
            return;
          }
          // Keep the browser response open until the token exchange and secure
          // save finish, then show the success page and return to the UI at the
          // same moment. The old flow showed "signed in" before the app had
          // tokens, making the UI appear to lag behind the browser.
          clearTimeout(timer);
          resolve({ code, response: res });
        } catch {
          res.writeHead(400, { Connection: 'close' });
          res.end('Bad request');
        }
      });
    });

    let pendingResponse: ServerResponse | null = null;
    try {
      let launchFailed: ((error: unknown) => void) | null = null;
      const launchError = new Promise<never>((_, reject) => {
        launchFailed = reject;
      });
      const launch = this.openExternal(authUrl.toString());
      launch.catch((error) => {
        launchFailed?.(error);
      });
      const pending = await Promise.race([callback, launchError]);
      pendingResponse = pending.response;
      const tokens = await this.exchangeCode(pending.code, verifier, redirectUri);
      await this.saveTokens(tokens);
      await sendOAuthPage(
        pendingResponse,
        200,
        buildOAuthResultPage(
          'success',
          'ElfSync is signed in',
          'You can close this tab and return to ElfSync.',
        ),
      );
      pendingResponse = null;
      return tokens;
    } catch (error) {
      if (pendingResponse) {
        const failedResponse = pendingResponse;
        pendingResponse = null;
        await sendOAuthPage(
          failedResponse,
          500,
          buildOAuthResultPage(
            'error',
            'Could not finish signing in',
            'Return to ElfSync and try again.',
          ),
        ).catch(() => undefined);
      }
      throw error;
    } finally {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections?.();
      await closed;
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
