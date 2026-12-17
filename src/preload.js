const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // Controller sends commands to display (via main process)
  sendCommand: (msg) => ipcRenderer.send('overlay-command', msg),

  // Controller gets list of displays
  getDisplays: () => ipcRenderer.invoke('get-displays'),

  // Controller: show the rest of a cut-off verse beside the window, or hide it
  showFlyout: (row) => ipcRenderer.invoke('flyout-show', row),
  hideFlyout: () => ipcRenderer.send('flyout-hide'),

  // Flyout window: receives the text to draw, and reports its size back
  onFlyoutContent: (callback) => {
    ipcRenderer.on('flyout-content', (_event, content) => callback(content));
  },
  flyoutMeasured: (size) => ipcRenderer.send('flyout-measured', size),

  // Display receives commands from main process
  onCommand: (callback) => {
    ipcRenderer.on('overlay-command', (_event, msg) => callback(msg));
  },

  // Remove listener on cleanup
  removeCommandListener: () => {
    ipcRenderer.removeAllListeners('overlay-command');
  },
});
