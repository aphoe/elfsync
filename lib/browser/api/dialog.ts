import { BrowserWindow, dialog } from 'electron';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { EngineSnapshot } from '../../common/engine/types';
import type { ApiContext } from './types';

async function popTestDialogPath(): Promise<string | null> {
  const queueFile = process.env.ELS_TEST_DIALOG_QUEUE;
  if (!queueFile) return null;
  try {
    const parsed = JSON.parse(await readFile(queueFile, 'utf8')) as string[];
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const next = parsed.shift()!;
    await writeFile(queueFile, JSON.stringify(parsed), 'utf8');
    return next;
  } catch {
    return null;
  }
}

function isInsideProtectedFolder(snapshot: EngineSnapshot | null, targetPath: string): boolean {
  if (!snapshot) return false;
  const target = path.resolve(targetPath).toLowerCase();
  for (const item of snapshot.items) {
    const itemPath = path.resolve(item.path);
    const root = (item.type === 'folder' ? itemPath : path.dirname(itemPath)).toLowerCase();
    if (target === root || target.startsWith(`${root}${path.sep}`)) return true;
  }
  return false;
}

export async function choosePaths(
  ctx: ApiContext,
  params: Record<string, unknown>,
): Promise<{ paths: string[] }> {
  const kind = params.kind === 'folder' ? 'folder' : 'file';
  if (ctx.config.testMode || ctx.config.useFakeDrive) {
    const queued = await popTestDialogPath();
    if (queued) return { paths: [queued] };
  }
  const properties: Array<'openFile' | 'openDirectory' | 'multiSelections'> =
    kind === 'folder' ? ['openDirectory'] : ['openFile'];
  if (params.multiple === true) properties.push('multiSelections');
  const options: Electron.OpenDialogOptions = {
    title: kind === 'folder' ? 'Choose a folder to protect' : 'Choose a file to protect',
    properties,
  };
  const mainWindow = ctx.windows.getMainWindow();
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, options)
    : await dialog.showOpenDialog(options);
  return { paths: result.canceled ? [] : result.filePaths };
}

export async function saveRecoveryKey(
  ctx: ApiContext,
  params: Record<string, unknown>,
): Promise<{ saved: boolean; path?: string; inProtectedFolder?: boolean }> {
  const text = String(params.text ?? '');
  const suggestedName = String(params.suggestedName ?? 'ElfSync-recovery-key.txt');
  let target: string | null = null;
  if (ctx.config.testMode || ctx.config.useFakeDrive) {
    target = path.join(ctx.config.profileDir, suggestedName);
  } else {
    const options: Electron.SaveDialogOptions = {
      title: 'Save your recovery key',
      defaultPath: suggestedName,
      filters: [{ name: 'Text file', extensions: ['txt'] }],
    };
    const mainWindow = ctx.windows.getMainWindow();
    const result = mainWindow
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { saved: false };
    target = result.filePath;
  }
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, text, { encoding: 'utf8', mode: 0o600 });
  return {
    saved: true,
    path: target,
    inProtectedFolder: isInsideProtectedFolder(ctx.engine.snapshot, target),
  };
}

export async function printRecoveryKey(
  ctx: ApiContext,
  params: Record<string, unknown>,
): Promise<{ printed: boolean; test?: boolean }> {
  const text = String(params.text ?? '');
  if (ctx.config.testMode || ctx.config.useFakeDrive) return { printed: true, test: true };
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br/>');
  const printWindow = new BrowserWindow({
    width: 720,
    height: 820,
    title: 'Print ElfSync recovery key',
    parent: ctx.windows.getMainWindow() ?? undefined,
    autoHideMenuBar: true,
  });
  printWindow.setMenuBarVisibility(false);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>ElfSync recovery key</title>
    <style>body{font-family:'Segoe UI',sans-serif;color:#112F36;padding:48px;line-height:1.6}
    h1{color:#1C7573} .key{font-family:Consolas,monospace;font-size:20px;background:#EFF9F8;border:1px solid #70DDCD;padding:20px;border-radius:5px;letter-spacing:1px}
    .warn{background:#FFF6E5;border-left:4px solid #D98B00;padding:12px 16px;margin-top:20px}</style></head>
    <body><h1>ElfSync recovery key</h1><p>Keep this page somewhere safe, outside your protected folders and outside your Google Drive backup.</p>
    <div class="key">${escaped}</div>
    <div class="warn">Anyone with this key can unlock your backup. ElfSync cannot reset your password. If you lose both your password and this key, your backup is permanently unreadable.</div>
    </body></html>`;
  await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  printWindow.webContents.print({ silent: false }, () => undefined);
  return { printed: true };
}
