// 回环镜像：把 127.0.0.1:<port> 的 TCP 连接转发到本机局域网 IP 的同一端口。
//
// 为什么需要：DSH Web 的 --host 只接受一个具体地址，开了局域网模式（web-lan.flag）
// 后回环不再监听；而 dsh-bridge 等插件把上游写死成 127.0.0.1:<dshPort>。本进程在
// 回环侧补一个监听，插件的反向代理（0.0.0.0:3082）才能到达 DSH。
//
// 用法：
//   node loopback-mirror.mjs --listen-port 3080 --target-host 192.168.31.217 [--target-port 3080] [--pid-file <path>]
//
// 已经有人在 127.0.0.1:<port> 监听（DSH 本身就是回环模式，或上一个镜像进程）时
// 直接以 0 退出：这种情形不需要镜像，也不能抢端口。
import net from 'node:net'
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'

function readArg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`)
  return at !== -1 && process.argv[at + 1] !== undefined ? process.argv[at + 1] : fallback
}

const listenPort = Number(readArg('listen-port', '3080'))
const targetHost = readArg('target-host', '127.0.0.1')
const targetPort = Number(readArg('target-port', String(listenPort)))
const pidFile = readArg('pid-file', '')

if (!Number.isInteger(listenPort) || listenPort <= 0 || listenPort > 65535
  || !Number.isInteger(targetPort) || targetPort <= 0 || targetPort > 65535) {
  console.error('loopback-mirror: invalid --listen-port / --target-port')
  process.exit(2)
}

// 只清掉自己写的 pid 文件：被新实例按旧 pid 收掉时，新实例可能已写入自己的 pid。
function cleanupPidFile() {
  if (pidFile === '') return
  try {
    if (readFileSync(pidFile, 'utf8').trim() === String(process.pid)) unlinkSync(pidFile)
  } catch {
    // pid 文件不存在或不可读：退出清理失败不影响监听本身。
  }
}

process.on('exit', cleanupPidFile)
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    cleanupPidFile()
    process.exit(0)
  })
}

const server = net.createServer((client) => {
  const upstream = net.connect({ host: targetHost, port: targetPort })
  const teardown = () => {
    client.destroy()
    upstream.destroy()
  }
  client.on('error', teardown)
  upstream.on('error', teardown)
  client.on('close', () => upstream.destroy())
  upstream.on('close', () => client.destroy())
  client.pipe(upstream)
  upstream.pipe(client)
})

server.on('error', (error) => {
  // 端口已被占用：说明回环本来就能用（DSH 回环模式，或已有镜像），无需再起一个。
  if (error.code === 'EADDRINUSE') process.exit(0)
  console.error(`loopback-mirror: ${error.message}`)
  process.exit(1)
})

server.listen(listenPort, '127.0.0.1', () => {
  if (pidFile !== '') {
    try {
      writeFileSync(pidFile, String(process.pid))
    } catch {
      // pid 文件写不进去只影响下次启动的旧实例回收，镜像本身照常工作。
    }
  }
  console.log(`loopback-mirror: 127.0.0.1:${listenPort} -> ${targetHost}:${targetPort}`)
})
