const { contextBridge, ipcRenderer } = require('electron')

const listeners = new Set()

ipcRenderer.on('lingxi:event', (_event, payload) => {
  for (const listener of [...listeners]) {
    try {
      listener(payload)
    } catch (error) {
      console.error('[preload] event listener failed', error)
    }
  }
})

const api = {
  onEvent(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  getBootstrap() {
    return ipcRenderer.invoke('lingxi:call', 'bootstrap', null)
  },
  call(type, payload) {
    return ipcRenderer.invoke('lingxi:call', type, payload ?? null)
  },
  send(type, payload) {
    ipcRenderer.send('lingxi:call-async', type, payload ?? null)
  },
  platform: process.platform,
}

contextBridge.exposeInMainWorld('lingxi', api)
