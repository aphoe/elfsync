import { createHash } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  DRIVE_FILE_SCOPE,
  GOOGLE_TOKEN_ENDPOINT,
  GoogleOAuth,
  GoogleOAuthError,
  buildOAuthResultPage,
  createPkcePair,
  googleOAuthErrorToStorageError,
  parseGoogleClientConfig,
  type GoogleTokenSet,
  type GoogleTokenStore,
} from '../../packages/engine/src/storage/google-oauth';
import { mapGoogleError } from '../../packages/engine/src/storage/google-drive';

function memoryTokenStore(): GoogleTokenStore & { saved: GoogleTokenSet | null } {
  const store = {
    saved: null as GoogleTokenSet | null,
    async load() {
      return store.saved;
    },
    async save(tokens: GoogleTokenSet) {
      store.saved = tokens;
    },
    async clear() {
      store.saved = null;
    },
  };
  return store;
}

describe('Google OAuth for installed apps', () => {
  it('parses Google-downloaded and flat client files', () => {
    const installed = parseGoogleClientConfig({
      installed: {
        client_id: 'abc.apps.googleusercontent.com',
        client_secret: 'secret',
        project_id: 'proj',
        redirect_uris: ['http://localhost'],
      },
    });
    expect(installed.clientId).toBe('abc.apps.googleusercontent.com');
    expect(installed.clientSecret).toBe('secret');
    expect(installed.projectId).toBe('proj');
    expect(parseGoogleClientConfig({ clientId: 'flat-id', clientSecret: 'flat-secret' })).toMatchObject({
      clientId: 'flat-id',
      clientSecret: 'flat-secret',
    });
    expect(() => parseGoogleClientConfig({})).toThrow(GoogleOAuthError);
  });

  it('creates an RFC 7636 S256 PKCE pair', () => {
    const pkce = createPkcePair();
    expect(pkce.verifier.length).toBeGreaterThanOrEqual(43);
    expect(pkce.verifier.length).toBeLessThanOrEqual(128);
    expect(pkce.challenge).toBe(createHash('sha256').update(pkce.verifier).digest('base64url'));
  });

  it('signs in through a 127.0.0.1 loopback redirect with PKCE and drive.file only, then refreshes and signs out', async () => {
    let nowMs = 1_000_000;
    const store = memoryTokenStore();
    let authUrlSeen = '';
    let tokenRequestCount = 0;
    let revokeCalled = false;
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === GOOGLE_TOKEN_ENDPOINT) {
        tokenRequestCount += 1;
        const body = new URLSearchParams(String(init?.body ?? ''));
        if (body.get('grant_type') === 'authorization_code') {
          expect(body.get('code')).toBe('auth-code-123');
          expect(body.get('code_verifier')).toBeTruthy();
          const challenge = authUrlSeen
            ? new URL(authUrlSeen).searchParams.get('code_challenge')
            : null;
          expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(challenge);
          expect(body.get('redirect_uri')).toBe(new URL(authUrlSeen).searchParams.get('redirect_uri'));
          return new Response(
            JSON.stringify({
              access_token: 'access-1',
              refresh_token: 'refresh-1',
              expires_in: 3600,
              token_type: 'Bearer',
              scope: DRIVE_FILE_SCOPE,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (body.get('grant_type') === 'refresh_token') {
          expect(body.get('refresh_token')).toBe('refresh-1');
          return new Response(
            JSON.stringify({ access_token: 'access-2', expires_in: 3600, token_type: 'Bearer' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
      }
      if (url.startsWith('https://oauth2.googleapis.com/revoke')) {
        revokeCalled = true;
        return new Response('', { status: 200 });
      }
      throw new Error(`Unexpected fetch ${url}`);
    };

    const oauth = new GoogleOAuth({
      client: { clientId: 'client-123.apps.googleusercontent.com', clientSecret: 'shh' },
      tokenStore: store,
      fetchImpl,
      now: () => nowMs,
      openExternal: async (url) => {
        authUrlSeen = url;
        const parsed = new URL(url);
        expect(parsed.origin + parsed.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
        expect(parsed.searchParams.get('client_id')).toBe('client-123.apps.googleusercontent.com');
        expect(parsed.searchParams.get('scope')).toBe(DRIVE_FILE_SCOPE);
        expect(parsed.searchParams.get('scope')).not.toContain('/auth/drive ');
        expect(parsed.searchParams.get('response_type')).toBe('code');
        expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
        expect(parsed.searchParams.get('access_type')).toBe('offline');
        const redirectUri = parsed.searchParams.get('redirect_uri')!;
        expect(redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
        // Simulate Google redirecting the system browser to the loopback listener.
        const callback = new URL(redirectUri);
        callback.searchParams.set('code', 'auth-code-123');
        callback.searchParams.set('state', parsed.searchParams.get('state')!);
        void fetch(callback.toString()).then((response) => response.text());
      },
    });

    const tokens = await oauth.signIn();
    expect(tokens.accessToken).toBe('access-1');
    expect(tokens.refreshToken).toBe('refresh-1');
    expect(store.saved?.accessToken).toBe('access-1');
    expect(await oauth.getAccessToken()).toBe('access-1');
    expect(tokenRequestCount).toBe(1);

    // Still valid within the hour: no network call.
    nowMs += 30 * 60 * 1000;
    expect(await oauth.getAccessToken()).toBe('access-1');
    expect(tokenRequestCount).toBe(1);

    // Expired: refresh with the stored refresh token.
    nowMs += 40 * 60 * 1000;
    expect(await oauth.getAccessToken()).toBe('access-2');
    expect(tokenRequestCount).toBe(2);
    expect(await oauth.forceRefresh()).toBe('access-2');
    expect(tokenRequestCount).toBe(3);

    await oauth.signOut();
    expect(revokeCalled).toBe(true);
    expect(store.saved).toBeNull();
    await expect(oauth.getAccessToken()).rejects.toMatchObject({ code: 'unauthorized' });
  });

  it('returns promptly after the browser page loads even when a connection is kept alive', async () => {
    const heldSockets: Socket[] = [];
    const oauth = new GoogleOAuth({
      client: { clientId: 'client-123' },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            access_token: 'access-fast',
            refresh_token: 'refresh-fast',
            expires_in: 3600,
            token_type: 'Bearer',
            scope: DRIVE_FILE_SCOPE,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      openExternal: async (url) => {
        const parsed = new URL(url);
        const redirect = new URL(parsed.searchParams.get('redirect_uri')!);
        const state = parsed.searchParams.get('state')!;
        const socket = connect(Number(redirect.port), '127.0.0.1');
        heldSockets.push(socket);
        await new Promise<void>((resolve, reject) => {
          socket.once('connect', () => resolve());
          socket.once('error', reject);
        });
        // Simulate a browser that keeps the HTTP/1.1 connection open after
        // receiving the "ElfSync is signed in" page.
        const received = new Promise<void>((resolve, reject) => {
          let data = '';
          socket.on('data', (chunk) => {
            data += chunk.toString('utf8');
            if (data.includes('ElfSync is signed in')) resolve();
          });
          socket.once('error', reject);
        });
        socket.write(
          `GET /?code=auth-code-keepalive&state=${encodeURIComponent(state)} HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${redirect.port}\r\n` +
            'Connection: keep-alive\r\n\r\n',
        );
        await received;
      },
    });

    const socketClosed = new Promise<void>((resolve) => {
      const held = heldSockets[0];
      if (!held || held.destroyed) resolve();
      else held.once('close', () => resolve());
    });
    const started = Date.now();
    const tokens = await oauth.signIn();
    const elapsed = Date.now() - started;
    expect(tokens.accessToken).toBe('access-fast');
    expect(elapsed).toBeLessThan(1000);
    await Promise.race([
      socketClosed,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('callback socket stayed open')), 1000)),
    ]);
    for (const socket of heldSockets) socket.destroy();
  });

  it('shows the browser success page only after token exchange so the app and page update together', async () => {
    const exchangeDelayMs = 400;
    let exchangeFinishedAt = 0;
    let pageShownAt = 0;
    const oauth = new GoogleOAuth({
      client: { clientId: 'client-123' },
      fetchImpl: async () => {
        await new Promise((resolve) => setTimeout(resolve, exchangeDelayMs));
        exchangeFinishedAt = Date.now();
        return new Response(
          JSON.stringify({
            access_token: 'access-slow',
            refresh_token: 'refresh-slow',
            expires_in: 3600,
            token_type: 'Bearer',
            scope: DRIVE_FILE_SCOPE,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
      openExternal: async (url) => {
        const parsed = new URL(url);
        const callback = new URL(parsed.searchParams.get('redirect_uri')!);
        callback.searchParams.set('code', 'auth-code-slow');
        callback.searchParams.set('state', parsed.searchParams.get('state')!);
        void fetch(callback.toString())
          .then((response) => response.text())
          .then((text) => {
            if (text.includes('ElfSync is signed in')) pageShownAt = Date.now();
          });
      },
    });

    const signInPromise = oauth.signIn();
    // The callback has reached the local server and token exchange is still in flight.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const pageShownBeforeExchangeFinished = pageShownAt > 0;

    const tokens = await signInPromise;
    const appDoneAt = Date.now();
    expect(tokens.accessToken).toBe('access-slow');
    expect(exchangeFinishedAt).toBeGreaterThan(0);
    expect(pageShownBeforeExchangeFinished).toBe(false);
    await Promise.race([
      new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          if (pageShownAt > 0) {
            clearInterval(timer);
            resolve();
          }
        }, 10);
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('success page never arrived')), 1000)),
    ]);
    expect(pageShownAt).toBeGreaterThanOrEqual(exchangeFinishedAt);
    expect(Math.abs(pageShownAt - appDoneAt)).toBeLessThan(300);
  });

  it('rejects a callback whose state does not match', async () => {
    const oauth = new GoogleOAuth({
      client: { clientId: 'client-123' },
      fetchImpl: async () => new Response('{}', { status: 500 }),
      openExternal: async (url) => {
        const parsed = new URL(url);
        const redirectUri = parsed.searchParams.get('redirect_uri')!;
        const callback = new URL(redirectUri);
        callback.searchParams.set('code', 'code');
        callback.searchParams.set('state', 'wrong-state');
        void fetch(callback.toString()).then((response) => response.text());
      },
    });
    await expect(oauth.signIn()).rejects.toMatchObject({ code: 'state_mismatch' });
  });

  it('renders a centred ElfSync-branded result page for the browser sign-in tab', () => {
    const success = buildOAuthResultPage(
      'success',
      'ElfSync is signed in',
      'You can close this tab and return to ElfSync.',
    );
    expect(success).toContain('ElfSync is signed in');
    expect(success).toContain('You can close this tab and return to ElfSync.');
    expect(success).toContain('text-align: center');
    expect(success).toContain('align-items: center');
    expect(success).toContain('justify-content: center');
    expect(success).toContain('#EFF9F8');
    expect(success).toContain('#1C7573');
    expect(success).toContain('#112F36');
    expect(success).toContain("'Segoe UI Variable', 'Segoe UI'");
    expect(success).toContain('data-testid="oauth-result-page"');

    const failure = buildOAuthResultPage('error', '<Bad & "state">', "Don't continue");
    expect(failure).toContain('&lt;Bad &amp; &quot;state&quot;&gt;');
    expect(failure).toContain('Don&#39;t continue');
    expect(failure).not.toContain('<Bad & "state">');
  });

  it('maps OAuth failures and Google Drive HTTP errors to common storage errors', () => {
    expect(googleOAuthErrorToStorageError(new GoogleOAuthError('network', 'down'))).toMatchObject({
      kind: 'offline',
    });
    expect(googleOAuthErrorToStorageError(new GoogleOAuthError('unauthorized', 'revoked'))).toMatchObject({
      kind: 'unauthorized',
    });
    expect(mapGoogleError(401, '{}').kind).toBe('unauthorized');
    expect(
      mapGoogleError(403, JSON.stringify({ error: { errors: [{ reason: 'storageQuotaExceeded' }] } })).kind,
    ).toBe('full');
    expect(
      mapGoogleError(403, JSON.stringify({ error: { errors: [{ reason: 'userRateLimitExceeded' }] } }), 1500),
    ).toMatchObject({ kind: 'rate_limited', retryAfterMs: 1500 });
    expect(mapGoogleError(404, '{}').kind).toBe('not_found');
    expect(mapGoogleError(429, '{}', 2000)).toMatchObject({ kind: 'rate_limited', retryAfterMs: 2000 });
    expect(mapGoogleError(409, '{}').kind).toBe('conflict');
    expect(mapGoogleError(400, JSON.stringify({ error: { message: 'bad' } })).kind).toBe('invalid');
    expect(mapGoogleError(503, '{}').kind).toBe('offline');
    expect(mapGoogleError(403, '{}').kind).toBe('unauthorized');
  });
});
