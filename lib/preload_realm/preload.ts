import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { createElfSyncApi } from './api/elfsync-api';

const api = createElfSyncApi({
  ipcRenderer,
  getPathForFile: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
});

contextBridge.exposeInMainWorld('elfsync', api);
