/* tools/serve.js — 极简静态服务器（本机 localhost 打开，麦克风权限最稳）
 * 用法：node tools/serve.js [端口]   默认 8777，空闲 20 分钟后自动退出
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const port = parseInt(process.argv[2] || '8777', 10);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.wav': 'audio/wav', '.md': 'text/markdown; charset=utf-8', '.csv': 'text/csv; charset=utf-8' };

let idleTimer = null;
function touch() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { console.log('空闲 20 分钟，服务器退出'); process.exit(0); }, 20 * 60 * 1000);
}

const server = http.createServer((req, res) => {
  touch();
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/' || p === '') p = '/index.html';
  const file = path.join(root, path.normalize(p).replace(/^([/\\])+/, ''));
  if (!file.startsWith(root)) { res.writeHead(403); res.end('forbidden'); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404 ' + p); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(buf);
  });
});

server.listen(port, '127.0.0.1', () => {
  console.log('FFT 频谱仪已就绪：http://127.0.0.1:' + port + '/index.html');
  console.log('（这个窗口可以最小化，20 分钟没人访问会自动关闭）');
  touch();
});
