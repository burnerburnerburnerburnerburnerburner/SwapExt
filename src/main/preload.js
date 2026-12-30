'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('swapext', {
  inspectDropped: (files) => ipcRenderer.invoke('inspect', files.map((file) => webUtils.getPathForFile(file)).filter(Boolean)),
  chooseFiles: () => ipcRenderer.invoke('choose-files'),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  convert: (jobs) => ipcRenderer.send('convert', jobs),
  cancel: (id) => ipcRenderer.send('cancel', id),
  reveal: (file) => ipcRenderer.send('reveal', file),
  onJob: (listener) => ipcRenderer.on('job', (_, message) => listener(message)),
});
