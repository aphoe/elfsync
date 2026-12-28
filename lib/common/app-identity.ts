import { APP_NAME } from './engine/constants';

export interface AppIdentity {
  displayName: string;
  appUserModelId: string;
}

/**
 * Windows uses the Application User Model ID as the toast/balloon app name
 * when no matching Start-menu shortcut exists, so keep it equal to the app
 * title rather than the package-style id.
 */
export function resolveAppIdentity(testMode: boolean): AppIdentity {
  return {
    displayName: APP_NAME,
    appUserModelId: testMode ? `${APP_NAME}.test` : APP_NAME,
  };
}
