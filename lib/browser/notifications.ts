import { nativeImage, Notification } from 'electron';
import type { NotifyEvent } from '../common/engine/types';
import { resourcePath } from './config';

export function showOsNotification(notification: NotifyEvent, testMode: boolean): void {
  if (testMode) return;
  if (!Notification.isSupported()) return;
  try {
    const icon = nativeImage.createFromPath(resourcePath('build/icon.png'));
    new Notification({
      title: notification.title,
      body: notification.body,
      icon: icon.isEmpty() ? undefined : icon,
    }).show();
  } catch {
    // OS notification failures never interrupt backups.
  }
}
