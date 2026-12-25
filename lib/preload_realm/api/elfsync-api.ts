import type { IpcRenderer } from 'electron';
import type { AppEvent, ElfSyncApi } from '../../common/api';

export interface ElfSyncBridgeDeps {
  ipcRenderer: IpcRenderer;
  getPathForFile: (file: File) => string;
}

export function createElfSyncApi({ ipcRenderer, getPathForFile }: ElfSyncBridgeDeps): ElfSyncApi {
  return {
    invoke: async <T = unknown>(method: string, params?: unknown): Promise<T> => {
      const response = (await ipcRenderer.invoke('elfsync:invoke', method, params)) as
        | { ok: true; result: T }
        | { ok: false; error: { message: string; code?: string; kind?: string; name?: string } };
      if (!response.ok) {
        const error = new Error(response.error.message) as Error & { code?: string; kind?: string };
        if (response.error.code) error.code = response.error.code;
        if (response.error.kind) error.kind = response.error.kind;
        throw error;
      }
      return response.result;
    },
    onEvent: (callback: (event: AppEvent) => void): (() => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: AppEvent): void => {
        callback(payload);
      };
      ipcRenderer.on('elfsync:event', listener);
      return () => {
        ipcRenderer.removeListener('elfsync:event', listener);
      };
    },
    getPathForFile,
  };
}
