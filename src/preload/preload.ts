import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { ConnectionAPI } from '../shared/connection-api';

function subscribe<T>(channel: string, listener: (data: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, data: T) => listener(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}
const connection: ConnectionAPI = {
  openActions: () => ipcRenderer.invoke('actions:open'),
  getActiveSession: () => ipcRenderer.invoke('actions:state'),
  listDatabases: () => ipcRenderer.invoke('actions:databases'),
  readSchema: database => ipcRenderer.invoke('actions:read-schema', database),
  saveSchema: json => ipcRenderer.invoke('actions:save-schema', json),
  compareSchema: database => ipcRenderer.invoke('actions:compare-schema', database),
  disconnect: () => ipcRenderer.invoke('actions:disconnect'),
  loadSavedProfile: () => ipcRenderer.invoke('connection:load'),
  connect: request => ipcRenderer.invoke('connection:connect', request),
  onConnectionLost: listener => subscribe('connection:lost', listener),
  onProgress: listener => subscribe('connection:progress', listener)
};

contextBridge.exposeInMainWorld('connection', connection);
