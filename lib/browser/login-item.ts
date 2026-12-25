import { app } from 'electron';

export function applyLoginItemSetting(enabled: boolean, testMode: boolean): void {
  if (testMode) return;
  try {
    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath });
    } else {
      app.setLoginItemSettings({ openAtLogin: enabled, path: process.execPath, args: [app.getAppPath()] });
    }
  } catch {
    // Setting login items can fail in locked-down environments; never crash the app.
  }
}
