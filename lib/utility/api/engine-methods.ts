import type { ElfSyncEngine } from '../../common/engine/engine';

export interface EngineMethodHost {
  engine: ElfSyncEngine;
  shutdown: () => Promise<unknown>;
}

export async function handleEngineMethod(
  host: EngineMethodHost,
  method: string,
  params: Record<string, unknown> = {},
): Promise<unknown> {
  const { engine } = host;
  switch (method) {
    case 'init':
      return { snapshot: engine.getSnapshot() };
    case 'getSnapshot':
      return engine.getSnapshot();
    case 'setupNewVault': {
      const created = await engine.setupNewVault({
        password: String(params.password),
        clientId: typeof params.clientId === 'string' ? params.clientId : undefined,
        destination: params.destination === 'fake-drive' ? 'fake-drive' : undefined,
        account: params.account as { email?: string; name?: string } | undefined,
        rootName: typeof params.rootName === 'string' ? params.rootName : undefined,
      });
      return {
        ...created,
        vaultKeyBase64: engine.getVaultKeyBase64ForMain(),
        snapshot: engine.getSnapshot(),
      };
    }
    case 'loadVaultFromRemote':
      return engine.loadVaultFromRemote();
    case 'unlockWithPassword':
      await engine.unlockWithPassword(String(params.password));
      return { vaultKeyBase64: engine.getVaultKeyBase64ForMain(), snapshot: engine.getSnapshot() };
    case 'unlockWithRecoveryKey':
      await engine.unlockWithRecoveryKey(String(params.recoveryKey));
      return { vaultKeyBase64: engine.getVaultKeyBase64ForMain(), snapshot: engine.getSnapshot() };
    case 'unlockWithStoredKey':
      await engine.unlockWithStoredKey(String(params.keyBase64));
      return { snapshot: engine.getSnapshot() };
    case 'lock':
      await engine.lock();
      return { snapshot: engine.getSnapshot() };
    case 'verifyPassword':
      return engine.verifyPassword(String(params.password));
    case 'changePassword': {
      const document = await engine.changePassword(String(params.newPassword));
      return { document, snapshot: engine.getSnapshot() };
    }
    case 'replaceVaultKey': {
      const result = await engine.replaceVaultKey(String(params.newPassword));
      return {
        ...result,
        vaultKeyBase64: engine.getVaultKeyBase64ForMain(),
        snapshot: engine.getSnapshot(),
      };
    }
    case 'getVaultKeyBase64':
      return engine.getVaultKeyBase64ForMain();
    case 'setAccount':
      await engine.setAccount(params.account as { signedIn: boolean; email?: string; name?: string });
      return { snapshot: engine.getSnapshot() };
    case 'addItem': {
      const item = await engine.addItem(String(params.path), {
        mode: params.mode === 'sync' ? 'sync' : params.mode === 'backup' ? 'backup' : undefined,
        ignoreRules: Array.isArray(params.ignoreRules) ? params.ignoreRules.map(String) : undefined,
        name: typeof params.name === 'string' ? params.name : undefined,
      });
      return { item, snapshot: engine.getSnapshot() };
    }
    case 'stopProtecting':
      await engine.stopProtecting(String(params.itemId), {
        keepBackup: params.keepBackup !== false,
      });
      return { snapshot: engine.getSnapshot() };
    case 'setItemMode':
      await engine.setItemMode(String(params.itemId), params.mode === 'sync' ? 'sync' : 'backup');
      return { snapshot: engine.getSnapshot() };
    case 'setIgnoreRules':
      await engine.setIgnoreRules(
        String(params.itemId),
        Array.isArray(params.rules) ? params.rules.map(String) : [],
      );
      return { snapshot: engine.getSnapshot() };
    case 'previewIgnoreRules':
      return engine.previewIgnoreRules(
        String(params.itemId),
        Array.isArray(params.rules) ? params.rules.map(String) : undefined,
      );
    case 'pause':
      engine.pause();
      return { snapshot: engine.getSnapshot() };
    case 'resume':
      engine.resume();
      return { snapshot: engine.getSnapshot() };
    case 'pauseItem':
      await engine.pauseItem(String(params.itemId), String(params.reason ?? 'paused'));
      return { snapshot: engine.getSnapshot() };
    case 'resumeItem':
      await engine.resumeItem(String(params.itemId));
      return { snapshot: engine.getSnapshot() };
    case 'backupNow':
      await engine.backupNow();
      return { snapshot: engine.getSnapshot() };
    case 'reconcileAll':
      await engine.reconcileAll();
      return { snapshot: engine.getSnapshot() };
    case 'pollRemote':
      await engine.pollRemote();
      return { snapshot: engine.getSnapshot() };
    case 'restoreRootFromTrash':
      await engine.restoreRootFromTrash();
      return { snapshot: engine.getSnapshot() };
    case 'rebuildFromLocal':
      await engine.rebuildFromLocal();
      return { snapshot: engine.getSnapshot() };
    case 'getItemDetail':
      return engine.getItemDetail(String(params.itemId));
    case 'getRestoreBrowse':
      return engine.browseBackup();
    case 'getConflictDetail':
      return engine.getConflictDetail(String(params.conflictId));
    case 'resolveConflict':
      await engine.resolveConflict(String(params.conflictId), params.resolution as never);
      return { snapshot: engine.getSnapshot() };
    case 'restore':
      return engine.restore(params as never);
    case 'restoreVersion':
      return engine.restoreVersionToLocal(String(params.versionId));
    case 'previewVersion':
      return engine.previewVersion(String(params.versionId));
    case 'planRestoreRoots': {
      const roots = Array.isArray(params.originalRoots) ? params.originalRoots.map(String) : [];
      return engine.planRestoreRoots(roots, String(params.homeDir ?? ''), String(params.username ?? ''));
    }
    case 'updateSettings':
      return {
        settings: await engine.updateSettings(params as never),
        snapshot: engine.getSnapshot(),
      };
    case 'planLinkSyncItem':
      return engine.planLinkSyncItem(String(params.itemId), String(params.localPath));
    case 'linkSyncItem': {
      const result = await engine.linkSyncItem(String(params.itemId), String(params.localPath), {
        onExisting: params.onExisting as never,
      });
      return { ...result, snapshot: engine.getSnapshot() };
    }
    case 'checkMonthlyRestoreCheck':
      return engine.checkMonthlyRestoreCheck();
    case 'getVaultDocument':
      return engine.getVaultDocument();
    case 'shutdown':
      return host.shutdown();
    default:
      throw new Error(`Unknown engine method: ${method}`);
  }
}
