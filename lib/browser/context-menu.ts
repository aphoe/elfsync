import { execFileSync } from 'node:child_process';

export const CONTEXT_MENU_FILE_KEY = 'HKCU\\Software\\Classes\\*\\shell\\ElfSync';
export const CONTEXT_MENU_FOLDER_KEY = 'HKCU\\Software\\Classes\\Directory\\shell\\ElfSync';
export const CONTEXT_MENU_FILE_LABEL = 'Back up this file with ElfSync';
export const CONTEXT_MENU_FOLDER_LABEL = 'Back up this folder with ElfSync';

export interface ContextMenuPaths {
  isPackaged: boolean;
  execPath: string;
  appPath: string;
  iconPath: string;
}

export interface ExplorerContextMenuOptions extends ContextMenuPaths {
  platform?: NodeJS.Platform;
  testMode?: boolean;
  runReg?: (args: string[]) => boolean;
}

function quote(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`;
}

function registryAdd(key: string, name: string, value: string): string[] {
  return name === ''
    ? ['add', key, '/ve', '/t', 'REG_SZ', '/d', value, '/f']
    : ['add', key, '/v', name, '/t', 'REG_SZ', '/d', value, '/f'];
}

function contextMenuCommand(paths: ContextMenuPaths): string {
  const command =
    paths.isPackaged
      ? `${quote(paths.execPath)} --backup="%1"`
      : `${quote(paths.execPath)} ${quote(paths.appPath)} --backup="%1"`;
  return command;
}

export function buildContextMenuRegistryCommands(paths: ContextMenuPaths): string[][] {
  const icon = `${quote(paths.iconPath)},0`;
  const command = contextMenuCommand(paths);
  return [
    registryAdd(CONTEXT_MENU_FILE_KEY, '', CONTEXT_MENU_FILE_LABEL),
    registryAdd(CONTEXT_MENU_FILE_KEY, 'Icon', icon),
    registryAdd(`${CONTEXT_MENU_FILE_KEY}\\command`, '', command),
    registryAdd(CONTEXT_MENU_FOLDER_KEY, '', CONTEXT_MENU_FOLDER_LABEL),
    registryAdd(CONTEXT_MENU_FOLDER_KEY, 'Icon', icon),
    registryAdd(`${CONTEXT_MENU_FOLDER_KEY}\\command`, '', command),
  ];
}

export function buildContextMenuDeleteCommands(): string[][] {
  return [
    ['delete', CONTEXT_MENU_FILE_KEY, '/f'],
    ['delete', CONTEXT_MENU_FOLDER_KEY, '/f'],
  ];
}

function cleanPathValue(raw: string | undefined): string | null {
  if (!raw) return null;
  let value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    value = value.slice(1, -1);
  }
  if (!value || value.startsWith('--')) return null;
  return value;
}

export function extractBackupPathsFromArgv(argv: readonly string[]): string[] {
  const paths: string[] = [];
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg.startsWith('--backup=')) {
      const value = cleanPathValue(arg.slice('--backup='.length));
      if (value) paths.push(value);
      continue;
    }
    if (arg !== '--backup') continue;
    const value = cleanPathValue(argv[index + 1]);
    if (value) {
      paths.push(value);
      index += 1;
    }
  }
  return paths;
}

function defaultRunReg(args: string[]): boolean {
  try {
    execFileSync('reg.exe', args, { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Keeps the per-user HKCU Explorer verbs in sync with the Settings toggle.
 * Applying the same state twice is a no-op so frequent snapshot updates do
 * not spawn reg.exe repeatedly.
 */
export class ExplorerContextMenuController {
  private readonly platform: NodeJS.Platform;
  private readonly testMode: boolean;
  private readonly paths: ContextMenuPaths;
  private readonly runReg: (args: string[]) => boolean;
  private appliedSignature: string | null = null;

  constructor(options: ExplorerContextMenuOptions) {
    this.platform = options.platform ?? process.platform;
    this.testMode = options.testMode ?? false;
    this.paths = {
      isPackaged: options.isPackaged,
      execPath: options.execPath,
      appPath: options.appPath,
      iconPath: options.iconPath,
    };
    this.runReg = options.runReg ?? defaultRunReg;
  }

  apply(enabled: boolean): boolean {
    if (this.platform !== 'win32' || this.testMode) return false;
    const commands = enabled
      ? buildContextMenuRegistryCommands(this.paths)
      : buildContextMenuDeleteCommands();
    const signature = enabled ? JSON.stringify(commands) : 'remove';
    if (this.appliedSignature === signature) return false;

    let succeeded = true;
    for (const args of commands) {
      try {
        if (!this.runReg(args)) succeeded = false;
      } catch {
        succeeded = false;
      }
    }
    if (succeeded) this.appliedSignature = signature;
    return succeeded;
  }
}
