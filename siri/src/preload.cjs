const { contextBridge, ipcRenderer } = require('electron')

const listeners = new Set()

ipcRenderer.on('siri:event', (_event, payload) => {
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
    return ipcRenderer.invoke('siri:call', 'bootstrap', null)
  },
  call(type, payload) {
    return ipcRenderer.invoke('siri:call', type, payload ?? null)
  },
  send(type, payload) {
    ipcRenderer.send('siri:call-async', type, payload ?? null)
  },
  platform: process.platform,
}

contextBridge.exposeInMainWorld('siri', api)
