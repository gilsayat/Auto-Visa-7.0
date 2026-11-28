const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronDesktop', {
  isElectron: true,
  modelsBaseUrl: 'app://local/models/',
  appVersion: '1.0.0',
  openPortraitDialog: () => ipcRenderer.invoke('desktop:open-portrait'),
  savePrintDialog: (suggestedName, bytes) =>
    ipcRenderer.invoke('desktop:save-print', { suggestedName, bytes }),
  openInExplorer: (filePath) => ipcRenderer.invoke('desktop:open-in-explorer', filePath),
});
