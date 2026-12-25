import { ipcMain } from 'electron';
import { serializeError } from '../../common/errors';
import { getBootstrap, getHomeInfo, openExternal, showItemInFolder } from './app';
import { getAuthStatus, signIn, signOut } from './auth';
import { choosePaths, printRecoveryKey, saveRecoveryKey } from './dialog';
import { callEngineMethod, ENGINE_METHODS } from './engine';
import type { ApiContext } from './types';

export type { ApiContext } from './types';

async function handleMainMethod(
  ctx: ApiContext,
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  switch (method) {
    case 'app.getBootstrap':
      return getBootstrap(ctx);
    case 'auth.status':
      return getAuthStatus(ctx);
    case 'auth.signIn':
      return signIn(ctx);
    case 'auth.signOut':
      return signOut(ctx);
    case 'dialog.choosePaths':
      return choosePaths(ctx, params);
    case 'dialog.saveRecoveryKey':
      return saveRecoveryKey(ctx, params);
    case 'dialog.printRecoveryKey':
      return printRecoveryKey(ctx, params);
    case 'app.getHomeInfo':
      return getHomeInfo();
    case 'app.openExternal':
      return openExternal(params);
    case 'app.showItemInFolder':
      return showItemInFolder(params);
    default:
      throw new Error(`Blocked or unknown method: ${method}`);
  }
}

export function registerIpc(ctx: ApiContext): void {
  ipcMain.handle('elfsync:invoke', async (_event, method: unknown, params: unknown) => {
    try {
      if (typeof method !== 'string') throw new Error('Invalid method');
      const payload =
        params && typeof params === 'object' ? (params as Record<string, unknown>) : {};
      let result: unknown;
      if (method.startsWith('app.') && method !== 'app.openExternal') {
        result = await handleMainMethod(ctx, method, payload);
      } else if (
        method.startsWith('auth.') ||
        method.startsWith('dialog.') ||
        method === 'app.openExternal'
      ) {
        result = await handleMainMethod(ctx, method, payload);
      } else if (ENGINE_METHODS.has(method)) {
        result = await callEngineMethod(ctx, method, payload);
      } else {
        throw new Error(`Blocked or unknown method: ${method}`);
      }
      return { ok: true, result };
    } catch (error) {
      return { ok: false, error: serializeError(error) };
    }
  });
}
