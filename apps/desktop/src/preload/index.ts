import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('rawi', {
  call: (method: string, ...args: unknown[]) => ipcRenderer.invoke('rawi', method, args),
  onProgress: (cb: (p: unknown) => void) => {
    const fn = (_e: unknown, p: unknown) => cb(p);
    ipcRenderer.on('rawi:progress', fn);
    return () => ipcRenderer.removeListener('rawi:progress', fn);
  },
  /* App update status and download progress (main/updater.ts). */
  onUpdate: (cb: (s: unknown) => void) => {
    const fn = (_e: unknown, s: unknown) => cb(s);
    ipcRenderer.on('rawi:update', fn);
    return () => ipcRenderer.removeListener('rawi:update', fn);
  },
});
