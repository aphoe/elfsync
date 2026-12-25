import { app, shell } from 'electron';
import os from 'node:os';
import type { AppBootstrap, AppInfo } from '../../common/api';
import { APP_NAME, APP_TAGLINE, LICENSE_NAME, SOURCE_URL } from '../../common/engine/constants';
import type { ApiContext } from './types';

export async function getBootstrap(ctx: ApiContext): Promise<AppBootstrap> {
  await ctx.engine.waitUntilReady();
  let snapshot = await ctx.engine.ensureSnapshot();
  const auth = await ctx.auth.status();
  if (auth.signedIn && snapshot && !snapshot.account.signedIn) {
    await ctx.engine.call('setAccount', { account: auth.account }).catch(() => undefined);
    snapshot = ctx.engine.snapshot ?? snapshot;
  }
  const currentSnapshot = ctx.engine.snapshot ?? snapshot;
  if (!currentSnapshot) {
    throw new Error('The backup engine did not return a snapshot');
  }
  const appInfo: AppInfo = {
    name: APP_NAME,
    version: app.getVersion(),
    license: LICENSE_NAME,
    sourceUrl: SOURCE_URL,
    tagline: APP_TAGLINE,
  };
  return {
    snapshot: currentSnapshot,
    auth,
    googleConfigured: ctx.auth.googleConfigured,
    testMode: ctx.config.testMode,
    appInfo,
    homeInfo: { homeDir: app.getPath('home'), username: os.userInfo().username },
  };
}

export function getHomeInfo(): { homeDir: string; username: string } {
  return { homeDir: app.getPath('home'), username: os.userInfo().username };
}

export async function openExternal(params: Record<string, unknown>): Promise<{ opened: boolean }> {
  const url = String(params.url ?? '');
  const allowed = url === SOURCE_URL || url.startsWith(`${SOURCE_URL}/`);
  if (!allowed) throw new Error('That link is not allowed');
  await shell.openExternal(url);
  return { opened: true };
}

export function showItemInFolder(params: Record<string, unknown>): { ok: boolean } {
  if (typeof params.path === 'string') shell.showItemInFolder(params.path);
  return { ok: true };
}
