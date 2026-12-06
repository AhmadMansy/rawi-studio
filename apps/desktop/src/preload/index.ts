import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('rawi', {
  call: (method: string, ...args: unknown[]) => ipcRenderer.invoke('rawi', method, args),
  onProgress: (cb: (p: unknown) => void) => {
    const fn = (_e: unknown, p: unknown) => cb(p);
    ipcRenderer.on('rawi:progress', fn);
    return () => ipcRenderer.removeListener('rawi:progress', fn);
  },
});
