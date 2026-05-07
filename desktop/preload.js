const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('api', {
  // Window
  minimize: () => ipcRenderer.send('window-minimize'),
  maximize: () => ipcRenderer.send('window-maximize'),
  close:    () => ipcRenderer.send('window-close'),

  // Files
  openFileDialog: () => ipcRenderer.invoke('open-file-dialog'),

  // Auth
  login:         (args) => ipcRenderer.invoke('login', args),
  logout:        (args) => ipcRenderer.invoke('logout', args),
  extendSession: (args) => ipcRenderer.invoke('extend-session', args),

  // Documents
  uploadFile:       (args) => ipcRenderer.invoke('upload-file', args),
  getDocStatus:     (args) => ipcRenderer.invoke('get-doc-status', args),
  reindexDocument:  (args) => ipcRenderer.invoke('reindex-document', args),

  // Metadata dropdowns
  getDivisions:    (args) => ipcRenderer.invoke('get-divisions', args),
  getCategories:   (args) => ipcRenderer.invoke('get-categories', args),
  getSubcategories:(args) => ipcRenderer.invoke('get-subcategories', args),
})
