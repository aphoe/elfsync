import type { EngineSnapshot, NotifyEvent } from '../../../../packages/engine/src/types';

export interface AccountStatus {
  signedIn: boolean;
  email?: string;
  name?: string;
}

export interface AuthStatus {
  configured: boolean;
  signedIn: boolean;
  account: AccountStatus;
  testMode: boolean;
}

export interface AppInfo {
  name: string;
  version: string;
  license: string;
  sourceUrl: string;
  tagline: string;
}

export interface AppBootstrap {
  snapshot: EngineSnapshot;
  auth: AuthStatus;
  googleConfigured: boolean;
  testMode: boolean;
  appInfo: AppInfo;
  homeInfo: { homeDir: string; username: string };
}

export type AppEvent =
  | { type: 'snapshot'; data: EngineSnapshot }
  | { type: 'notify'; data: NotifyEvent };

export interface ElfSyncApi {
  invoke<T = unknown>(method: string, params?: unknown): Promise<T>;
  onEvent(callback: (event: AppEvent) => void): () => void;
  getPathForFile(file: File): string;
}

export interface ApiErrorPayload {
  name?: string;
  message: string;
  code?: string;
  kind?: string;
}

declare global {
  interface Window {
    elfsync: ElfSyncApi;
  }
}
