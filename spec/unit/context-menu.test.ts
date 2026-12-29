import { describe, expect, it } from 'vitest';
import {
  CONTEXT_MENU_FILE_KEY,
  CONTEXT_MENU_FOLDER_KEY,
  ExplorerContextMenuController,
  extractBackupPathsFromArgv,
} from '../../lib/browser/context-menu';
import { DEFAULT_SETTINGS } from '../../lib/common/engine/constants';

function addValue(key: string, name: string, value: string): string[] {
  return name === ''
    ? ['add', key, '/ve', '/t', 'REG_SZ', '/d', value, '/f']
    : ['add', key, '/v', name, '/t', 'REG_SZ', '/d', value, '/f'];
}

describe('Windows Explorer context menu integration', () => {
  it('enables the Explorer context menu integration by default', () => {
    expect(DEFAULT_SETTINGS.explorerContextMenu).toBe(true);
  });

  it('writes file and folder verbs with the ElfSync logo and command for packaged builds', () => {
    const calls: string[][] = [];
    const controller = new ExplorerContextMenuController({
      platform: 'win32',
      testMode: false,
      isPackaged: true,
      execPath: 'C:\\Program Files\\ElfSync\\ElfSync.exe',
      appPath: 'C:\\Program Files\\ElfSync\\resources\\app.asar',
      iconPath: 'C:\\Program Files\\ElfSync\\resources\\build\\icon.ico',
      runReg: (args) => {
        calls.push(args);
        return true;
      },
    });

    expect(controller.apply(true)).toBe(true);
    const icon = '"C:\\Program Files\\ElfSync\\resources\\build\\icon.ico",0';
    const command = '"C:\\Program Files\\ElfSync\\ElfSync.exe" --backup="%1"';
    expect(calls).toEqual([
      addValue(CONTEXT_MENU_FILE_KEY, '', 'Back up this file with ElfSync'),
      addValue(CONTEXT_MENU_FILE_KEY, 'Icon', icon),
      addValue(`${CONTEXT_MENU_FILE_KEY}\\command`, '', command),
      addValue(CONTEXT_MENU_FOLDER_KEY, '', 'Back up this folder with ElfSync'),
      addValue(CONTEXT_MENU_FOLDER_KEY, 'Icon', icon),
      addValue(`${CONTEXT_MENU_FOLDER_KEY}\\command`, '', command),
    ]);

    expect(controller.apply(true)).toBe(false);
    expect(calls).toHaveLength(6);

    expect(controller.apply(false)).toBe(true);
    expect(calls.slice(6)).toEqual([
      ['delete', CONTEXT_MENU_FILE_KEY, '/f'],
      ['delete', CONTEXT_MENU_FOLDER_KEY, '/f'],
    ]);
    expect(controller.apply(false)).toBe(false);
  });

  it('passes the app path in development builds and can be disabled', () => {
    const calls: string[][] = [];
    const controller = new ExplorerContextMenuController({
      platform: 'win32',
      testMode: false,
      isPackaged: false,
      execPath: 'C:\\electron\\electron.exe',
      appPath: 'C:\\repo\\elfsync',
      iconPath: 'C:\\repo\\elfsync\\build\\icon.ico',
      runReg: (args) => {
        calls.push(args);
        return true;
      },
    });
    controller.apply(true);
    expect(calls).toContainEqual(
      addValue(
        `${CONTEXT_MENU_FILE_KEY}\\command`,
        '',
        '"C:\\electron\\electron.exe" "C:\\repo\\elfsync" --backup="%1"',
      ),
    );

    const skipped: string[][] = [];
    new ExplorerContextMenuController({
      platform: 'win32',
      testMode: true,
      isPackaged: true,
      execPath: 'C:\\ElfSync.exe',
      appPath: 'C:\\app.asar',
      iconPath: 'C:\\icon.ico',
      runReg: (args) => {
        skipped.push(args);
        return true;
      },
    }).apply(true);
    expect(skipped).toEqual([]);
  });

  it('parses file and folder paths passed with --backup from the context menu command', () => {
    expect(
      extractBackupPathsFromArgv([
        'C:\\Program Files\\ElfSync\\ElfSync.exe',
        '--backup',
        'C:\\Users\\Me\\My Documents\\notes.txt',
      ]),
    ).toEqual(['C:\\Users\\Me\\My Documents\\notes.txt']);
    expect(
      extractBackupPathsFromArgv([
        'C:\\electron\\electron.exe',
        'C:\\repo\\elfsync',
        '--backup',
        'C:\\Work',
        '--backup',
        'C:\\Other',
      ]),
    ).toEqual(['C:\\Work', 'C:\\Other']);
    expect(extractBackupPathsFromArgv(['ElfSync.exe'])).toEqual([]);
    expect(extractBackupPathsFromArgv(['ElfSync.exe', '--other', 'C:\\Work'])).toEqual([]);
    expect(extractBackupPathsFromArgv(['ElfSync.exe', '--backup'])).toEqual([]);
    expect(
      extractBackupPathsFromArgv([
        'C:\\Program Files\\ElfSync\\ElfSync.exe',
        '--backup=C:\\Temp Folder\\My File.txt',
        '--allow-file-access-from-files',
        '--source-app-id',
        'C:\\Program Files\\ElfSync\\resources\\app.asar',
      ]),
    ).toEqual(['C:\\Temp Folder\\My File.txt']);
  });
});
