// Tiny HTTPS terminator for the LAN entry: https://<lan-ip>:3443 -> http://127.0.0.1:3080.
// Keeps the browser's Host header intact so DSH's bind-address fence accepts it.
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
const host = process.env.LAN_TLS_HOST || '192.168.31.22'
const port = Number(process.env.LAN_TLS_PORT || 3443)
const upstreamHost = process.env.LAN_TLS_UPSTREAM_HOST || '127.0.0.1'
const upstreamPort = Number(process.env.LAN_TLS_UPSTREAM_PORT || 3080)

const server = https.createServer(
  {
    key: fs.readFileSync(path.join(dir, 'server-key.pem')),
    cert: fs.readFileSync(path.join(dir, 'server.pem')),
  },
  (req, res) => {
    const upstream = http.request(
      { host: upstreamHost, port: upstreamPort, method: req.method, path: req.url, headers: req.headers },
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
  },
)

server.on('upgrade', (req, socket, head) => {
  const upstream = net.connect(upstreamPort, upstreamHost, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`]
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`)
    }
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
    if (head && head.length) upstream.write(head)
    upstream.pipe(socket)
    socket.pipe(upstream)
  })
  upstream.on('error', () => socket.destroy())
  socket.on('error', () => upstream.destroy())
})

server.on('error', (err) => {
  console.error(`lan-tls: ${err.message}`)
  process.exit(1)
})

server.listen(port, host, () => {
  console.log(`lan-tls: https://${host}:${port}/ -> http://${upstreamHost}:${upstreamPort}`)
})
