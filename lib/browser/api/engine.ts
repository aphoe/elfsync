import { attachGoogleClientId } from '../google-config';
import type { ApiContext } from './types';

export const ENGINE_METHODS = new Set([
  'init',
  'getSnapshot',
  'setupNewVault',
  'loadVaultFromRemote',
  'unlockWithPassword',
  'unlockWithRecoveryKey',
  'unlockWithStoredKey',
  'lock',
  'verifyPassword',
  'changePassword',
  'replaceVaultKey',
  'getVaultKeyBase64',
  'addItem',
  'stopProtecting',
  'setItemMode',
  'setIgnoreRules',
  'previewIgnoreRules',
  'pause',
  'resume',
  'pauseItem',
  'resumeItem',
  'backupNow',
  'reconcileAll',
  'pollRemote',
  'restoreRootFromTrash',
  'rebuildFromLocal',
  'getItemDetail',
  'getRestoreBrowse',
  'getConflictDetail',
  'resolveConflict',
  'restore',
  'restoreVersion',
  'previewVersion',
  'planRestoreRoots',
  'updateSettings',
  'planLinkSyncItem',
  'linkSyncItem',
  'checkMonthlyRestoreCheck',
  'getVaultDocument',
]);

export async function callEngineMethod(
  ctx: ApiContext,
  method: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  const result = await ctx.engine.call(
    method,
    attachGoogleClientId(method, payload, ctx.auth.oauthClientId),
  );
  if (method === 'updateSettings') {
    await ctx.engine.applySettingsChange();
  }
  return result;
}
