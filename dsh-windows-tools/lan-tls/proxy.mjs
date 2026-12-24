// HTTPS terminators for the LAN safe-context entries:
//   https://<lan-ip>:3443 -> http://127.0.0.1:3080  (DeepSeek Harness Web GUI)
//   https://<lan-ip>:3444 -> http://127.0.0.1:3090  (DOCK navigation portal)
// The Host header is kept intact so DSH's bind-address fence and the portal's
// same-origin checks see the browser's real authority. The portal is told the
// original scheme via X-Forwarded-Proto so its session cookie is marked Secure.
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const host = process.env.LAN_TLS_HOST || '192.168.31.22'
const upstreamHost = process.env.LAN_TLS_UPSTREAM_HOST || '127.0.0.1'
const cert = {
  key: fs.readFileSync(path.join(dir, 'server-key.pem')),
  cert: fs.readFileSync(path.join(dir, 'server.pem')),
}

const entries = [
  {
    name: 'dsh',
    port: Number(process.env.LAN_TLS_PORT || 3443),
    upstreamPort: Number(process.env.LAN_TLS_UPSTREAM_PORT || 3080),
    forwardedProto: false,
  },
  {
    name: 'dock',
    port: Number(process.env.DOCK_TLS_PORT || 3444),
    upstreamPort: Number(process.env.DOCK_TLS_UPSTREAM_PORT || 3090),
    forwardedProto: true,
  },
]

function createProxy(entry) {
  const server = https.createServer(cert, (req, res) => {
    const headers = { ...req.headers }
    if (entry.forwardedProto) headers['x-forwarded-proto'] = 'https'
    const upstream = http.request(
      { host: upstreamHost, port: entry.upstreamPort, method: req.method, path: req.url, headers },
      (upRes) => {
        res.writeHead(upRes.statusCode || 502, upRes.headers)
        upRes.pipe(res)
      },
    )
    upstream.on('error', (err) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(`upstream unavailable: ${err.message}`)
    })
    req.pipe(upstream)
  })

  server.on('upgrade', (req, socket, head) => {
    const upstream = net.connect(entry.upstreamPort, upstreamHost, () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`]
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        if (entry.forwardedProto && req.rawHeaders[i].toLowerCase() === 'x-forwarded-proto') continue
        lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
      }
      if (entry.forwardedProto) lines.push('X-Forwarded-Proto: https')
      upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
      if (head && head.length) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    upstream.on('error', () => socket.destroy())
    socket.on('error', () => upstream.destroy())
  })

  server.on('error', (err) => {
    console.error(`lan-tls (${entry.name}): ${err.message}`)
    process.exit(1)
  })

  server.listen(entry.port, host, () => {
    console.log(`lan-tls (${entry.name}): https://${host}:${entry.port}/ -> http://${upstreamHost}:${entry.upstreamPort}`)
  })
}

for (const entry of entries) createProxy(entry)
