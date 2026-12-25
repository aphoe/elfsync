import { app, net, shell } from 'electron';
import path from 'node:path';
import type { AccountStatus, AuthStatus } from '../common/api';
import {
  GoogleOAuth,
  GoogleOAuthError,
} from '../common/engine/storage/google-oauth';
import type { AppConfig } from './config';
import { resolveGoogleClientConfig } from './google-config';
import { GoogleTokenFileStore, type SecureStore } from './secure-store';

/**
 * Main-process owner of Google sign-in. Refresh tokens live in safeStorage and
 * the renderer/engine only see status or short-lived access tokens.
 */
export class AuthService {
  private oauth: GoogleOAuth | null = null;
  private clientId: string | undefined;
  private configured = false;
  private testSignedIn = false;
  private testAccount: AccountStatus = { signedIn: false };

  constructor(
    private readonly config: AppConfig,
    private readonly secureStore: SecureStore,
  ) {}

  get googleConfigured(): boolean {
    return this.config.useFakeDrive ? true : this.configured;
  }

  get oauthClientId(): string | undefined {
    return this.clientId;
  }

  async initialize(): Promise<void> {
    if (this.config.useFakeDrive) return;
    const client = await resolveGoogleClientConfig({
      envPath: process.env.ELS_GOOGLE_CLIENT_JSON,
      envClientId: process.env.ELS_GOOGLE_CLIENT_ID,
      userDataDir: app.getPath('userData'),
      bundledDir: __dirname,
      resourcesDir: app.isPackaged ? process.resourcesPath : undefined,
      cwd: process.cwd(),
      execDir: path.dirname(app.getPath('exe')),
    });
    if (!client) {
      this.clientId = undefined;
      this.configured = false;
      return;
    }
    try {
      this.clientId = client.clientId;
      this.oauth = new GoogleOAuth({
        client,
        tokenStore: new GoogleTokenFileStore(this.secureStore),
        openExternal: async (url) => {
          await shell.openExternal(url);
        },
        // Chromium's network stack honours Windows proxy settings, so the token
        // exchange is not slower than the browser sign-in that just completed.
        fetchImpl: (input, init) => net.fetch(input as string, init),
      });
      this.configured = true;
    } catch {
      this.configured = false;
    }
  }

  async status(): Promise<AuthStatus> {
    if (this.config.useFakeDrive) {
      return {
        configured: true,
        signedIn: this.testSignedIn,
        account: this.testAccount,
        testMode: true,
      };
    }
    if (!this.configured || !this.oauth) {
      return {
        configured: false,
        signedIn: false,
        account: { signedIn: false },
        testMode: false,
      };
    }
    const session = await this.oauth.getSession();
    const account: AccountStatus = session
      ? {
          signedIn: true,
          ...(session.email ? { email: session.email } : {}),
          ...(session.name ? { name: session.name } : {}),
        }
      : { signedIn: false };
    return {
      configured: true,
      signedIn: Boolean(session),
      account,
      testMode: false,
    };
  }

  async signIn(): Promise<AuthStatus> {
    if (this.config.useFakeDrive) {
      this.testSignedIn = true;
      this.testAccount = { signedIn: true, name: 'Test Account', email: 'test@example.invalid' };
      return this.status();
    }
    if (!this.oauth) {
      throw new Error(
        'Google Drive connection is not available in this build. See README.md → Google setup if you built ElfSync yourself.',
      );
    }
    await this.oauth.signIn();
    return this.status();
  }

  async signOut(): Promise<AuthStatus> {
    if (this.config.useFakeDrive) {
      this.testSignedIn = false;
      this.testAccount = { signedIn: false };
    } else if (this.oauth) {
      await this.oauth.signOut();
    }
    return this.status();
  }

  async getAccessToken(): Promise<string> {
    if (!this.oauth) {
      throw new GoogleOAuthError('not_configured', 'Google Drive connection is not available in this build');
    }
    return this.oauth.getAccessToken();
  }

  async forceRefresh(): Promise<string> {
    if (!this.oauth) {
      throw new GoogleOAuthError('not_configured', 'Google Drive connection is not available in this build');
    }
    return this.oauth.forceRefresh();
  }
}
