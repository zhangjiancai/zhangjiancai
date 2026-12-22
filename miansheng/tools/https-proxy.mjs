/* Tailscale HTTPS 前置代理 —— 给眠声一个带合法证书的 HTTPS 入口。
 *
 * 为什么需要它：手机浏览器的麦克风和 PWA 安装只在安全上下文（HTTPS / localhost）下可用。
 * `tailscale serve` 需要管理员在管理台额外开启 Serve；但 **HTTPS 证书**这个开关已经打开了，
 * 所以直接用 `tailscale cert` 拿证书、自己在本机 443 上做一层反向代理，效果一样：
 * 流量仍然只在 WireGuard 隧道里，不经过任何第三方。
 *
 *   1) 取证书（90 天有效，过期重跑一次即可）：
 *        tailscale cert --cert-file .certs\cert.crt --key-file .certs\cert.key zjc20250914.tail92dd7d.ts.net
 *   2) 起代理：
 *        node tools/https-proxy.mjs            # 默认 https://<tailscale-ip>:443 -> 127.0.0.1:8779
 *
 * 参数：--target <url>  --cert <dir>  --port <n>  --bind <ip>
 * 默认只绑 Tailscale IP（100.x），局域网里的设备连不上，避免把 HTTPS 入口暴露给整个 LAN。
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const target = arg('target', process.env.SLEEP_HTTPS_TARGET || 'http://127.0.0.1:8779');
const certDir = path.resolve(root, arg('cert', process.env.SLEEP_HTTPS_CERT_DIR || '.certs'));
const port = Number(arg('port', process.env.SLEEP_HTTPS_PORT || 443));

/** Tailscale 的 100.64.0.0/10 地址；没有就退回所有网卡。 */
function tailscaleIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const it of list || []) {
      if (it.family === 'IPv4' && !it.internal && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(it.address)) return it.address;
    }
  }
  return '';
}
const bind = arg('bind', process.env.SLEEP_HTTPS_BIND || tailscaleIp() || '0.0.0.0');

const certFile = path.join(certDir, 'cert.crt');
const keyFile = path.join(certDir, 'cert.key');
for (const f of [certFile, keyFile]) {
  if (!fs.existsSync(f)) {
    console.error(`缺少证书文件：${f}\n先跑：tailscale cert --cert-file "${certFile}" --key-file "${keyFile}" zjc20250914.tail92dd7d.ts.net`);
    process.exit(2);
  }
}

const upstream = new URL(target);
const agent = new http.Agent({ keepAlive: true, maxSockets: 32 });

const server = https.createServer(
  { cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) },
  (req, res) => {
    const headers = { ...req.headers, host: upstream.host, 'x-forwarded-proto': 'https', 'x-forwarded-host': req.headers.host || '' };
    const proxy = http.request(
      { hostname: upstream.hostname, port: upstream.port || 80, path: req.url, method: req.method, headers, agent },
      (up) => {
        res.writeHead(up.statusCode || 502, up.headers);
        up.pipe(res);
      }
    );
    proxy.on('error', (err) => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(`upstream ${target} 不可用：${err.message}\n（眠声本地服务在跑吗？127.0.0.1:8779）`);
    });
    req.pipe(proxy);
  }
);

server.on('error', (err) => {
  console.error(`HTTPS 代理启动失败（${bind}:${port}）：${err.message}`);
  process.exit(1);
});

server.listen(port, bind, () => {
  console.log(`眠声 HTTPS：https://${bind === '0.0.0.0' ? '<本机地址>' : bind}:${port}/  ->  ${target}`);
  console.log(`证书：${certFile}（过期后重跑 tailscale cert 即可，90 天有效）`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { server.close(() => process.exit(0)); });
}
