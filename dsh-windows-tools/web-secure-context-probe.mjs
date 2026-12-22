// Probe a page for secure-context + microphone capability through CDP.
// Usage: node secure-context-probe.mjs <page-url> [debugPort]
const pageUrl = process.argv[2]
const port = process.argv[3] ?? '9223'

const created = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(pageUrl)}`, { method: 'PUT' })
if (!created.ok) throw new Error(`new target failed: ${created.status} ${await created.text()}`)
const target = await created.json()

const ws = new WebSocket(target.webSocketDebuggerUrl)
let nextId = 1
const pending = new Map()
const send = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++
  pending.set(id, { resolve, reject })
  ws.send(JSON.stringify({ id, method, params }))
})
ws.addEventListener('message', (event) => {
  const frame = JSON.parse(event.data)
  if (frame.id === undefined) return
  const slot = pending.get(frame.id)
  if (!slot) return
  pending.delete(frame.id)
  if (frame.error) slot.reject(new Error(JSON.stringify(frame.error)))
  else slot.resolve(frame.result)
})
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true })
  ws.addEventListener('error', reject, { once: true })
})

await send('Runtime.enable', {})
// Let the SPA boot and settle before asking anything.
await new Promise(resolve => setTimeout(resolve, 6000))

const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) return { threw: result.exceptionDetails.text, detail: result.exceptionDetails.exception?.description }
  return result.result.value
}

const report = {
  href: await evaluate('location.href'),
  title: await evaluate('document.title'),
  secureContext: await evaluate('window.isSecureContext'),
  hasMediaDevices: await evaluate('typeof navigator.mediaDevices'),
  hasMediaRecorder: await evaluate("typeof window.MediaRecorder"),
  mic: await evaluate(`(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const tracks = stream.getAudioTracks().map(t => ({ label: t.label, readyState: t.readyState }));
      stream.getTracks().forEach(t => t.stop());
      return { ok: true, tracks };
    } catch (error) { return { ok: false, name: error.name, message: error.message }; }
  })()`),
  micLabel: await evaluate(`(async () => {
    try { const list = await navigator.mediaDevices.enumerateDevices(); return list.filter(d => d.kind === 'audioinput').length; } catch (e) { return 'err:' + e.name; }
  })()`),
  boot: await evaluate("typeof window.__DSH_BOOT__"),
  bodySnippet: await evaluate("document.body.innerText.replace(/\\s+/g, ' ').slice(0, 160)"),
  voiceButtons: await evaluate(`[...document.querySelectorAll('button,[role=button]')]
    .map(el => (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim())
    .filter(text => /语音|麦克风|voice|mic/i.test(text)).slice(0, 8)`),
}

console.log(JSON.stringify(report, null, 2))
ws.close()
await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`)
