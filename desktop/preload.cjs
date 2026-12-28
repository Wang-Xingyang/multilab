const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('multilabDesktop', {
  getSettings: () => ipcRenderer.invoke('multilab:get-settings'),
  saveSettings: (patch) => ipcRenderer.invoke('multilab:save-settings', patch),
  chooseDirectory: (options) => ipcRenderer.invoke('multilab:choose-directory', options),
  openConfigFolder: () => ipcRenderer.invoke('multilab:open-config-folder'),
  onOpenSettings: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = () => callback();
    ipcRenderer.on('desktop:open-settings', listener);
    return () => ipcRenderer.removeListener('desktop:open-settings', listener);
  },
});
