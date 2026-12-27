'use strict'

/**
 * Fire-and-forget child process helper: detached, no stdio pipes and unref'ed so
 * Siri never holds the event loop open for a launched app.
 *
 * `windowsHide` defaults to true and is what we want for hidden helpers
 * (PowerShell Get-StartApps, taskkill, rundll32 lock). It must be FALSE for the
 * explorer.exe trampoline: Node maps `windowsHide: true` to libuv's
 * UV_PROCESS_WINDOWS_HIDE, which sets STARTF_USESHOWWINDOW/SW_HIDE for GUI
 * processes too, so explorer-created windows (File Explorer, newly activated
 * apps, "reveal in folder") can appear invisible. explorer.exe is a GUI
 * subsystem binary and never opens a console window, so leaving windowsHide
 * false there produces no console flash while keeping launched windows visible.
 */
function spawnDetachedHidden(spawnImpl, file, args, { env, windowsHide = true } = {}) {
  return new Promise((resolve, reject) => {
    let child
    try {
      child = spawnImpl(file, args, {
        detached: true,
        windowsHide: windowsHide !== false,
        stdio: 'ignore',
        shell: false,
        env,
      })
    } catch (error) {
      reject(error)
      return
    }
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      if (typeof child.removeListener === 'function') {
        child.removeListener('spawn', onSpawn)
        child.removeListener('error', onError)
      }
      if (error) {
        reject(error)
        return
      }
      try { if (typeof child.unref === 'function') child.unref() } catch { /* ignore */ }
      resolve()
    }
    const onSpawn = () => finish(null)
    const onError = (error) => finish(error || new Error('spawn failed'))
    child.once('spawn', onSpawn)
    child.once('error', onError)
  })
}

module.exports = { spawnDetachedHidden }
