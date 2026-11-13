#!/usr/bin/env node
// 回收 preview.mjs 留下的无头 Chrome。
//
// 背景：preview.mjs 每次运行会启动一组 chrome（浏览器主进程 + renderer/gpu/utility/
// crashpad），profile 目录形如 %TEMP%\dsh-cdp-<时间戳>。Windows 上 Chrome 会 re-exec，
// 只对 spawn 出来的那个 PID 调用 kill() 杀不干净，于是残留会一直堆着吃内存和 CPU。
//
// 判定「残留」的唯一依据：进程命令行里带着那个唯一的 profile 目录名
// （chrome 的每个子进程都会继承 --user-data-dir，crashpad 会带 --database）。
//
// 用法:
//   node tools/reap-cdp.mjs          # 清掉创建超过 15 分钟的残留
//   node tools/reap-cdp.mjs 60       # 超过 60 分钟的
//   node tools/reap-cdp.mjs 0        # 立刻清掉全部（含刚刚启动的，慎用）
//
// 也可以被 import：import { reapStaleCdp } from './reap-cdp.mjs'

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TMP = os.tmpdir();
const PREFIX = 'dsh-cdp-';

function ps(script) {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, maxBuffer: 1 << 20 },
      (_err, stdout) => resolve(String(stdout || '').trim()),
    );
  });
}

/**
 * 按 profile 目录名标识，杀掉一组的全部 chrome 相关进程。
 * @param {string} marker 形如 dsh-cdp-1794579718948
 * @returns {Promise<number>} 杀掉的数量
 */
export async function killCdpGroup(marker) {
  const m = String(marker).replace(/'/g, "''");
  const script = `
$m = '${m}'
$killed = 0
Get-CimInstance Win32_Process -Filter "Name='chrome.exe' or Name='crashpad_handler.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine -like "*$m*" } |
  ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; $killed++ } catch {} }
Write-Output $killed
`;
  return Number(await ps(script)) || 0;
}

/**
 * 清掉陈旧的 dsh-cdp 残留。
 * @param {{ olderThanMinutes?: number }} [opts] 默认 15 分钟；传 0 表示全部
 * @returns {Promise<{dirs: number, procs: number}>}
 */
export async function reapStaleCdp({ olderThanMinutes = 15 } = {}) {
  let names = [];
  try {
    names = (await fs.readdir(TMP, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && d.name.startsWith(PREFIX))
      .map((d) => d.name);
  } catch {
    return { dirs: 0, procs: 0 };
  }
  if (!names.length) return { dirs: 0, procs: 0 };

  const cutoff = Date.now() - Math.max(0, olderThanMinutes) * 60 * 1000;
  const stale = [];
  for (const name of names) {
    if (olderThanMinutes <= 0) {
      stale.push(name);
      continue;
    }
    const st = await fs.stat(path.join(TMP, name)).catch(() => null);
    if (st && st.birthtimeMs <= cutoff) stale.push(name);
  }
  if (!stale.length) return { dirs: 0, procs: 0 };

  const marks = stale.map((n) => `'${n.replace(/'/g, "''")}'`).join(',');
  const script = `
$marks = @(${marks})
$procs = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe' or Name='crashpad_handler.exe'" -ErrorAction SilentlyContinue)
$killed = @{}
foreach ($m in $marks) {
  foreach ($p in $procs) {
    if ($p.CommandLine -and $p.CommandLine -like "*$m*") {
      try { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue; $killed[$p.ProcessId] = 1 } catch {}
    }
  }
}
Start-Sleep -Milliseconds 500
foreach ($m in $marks) {
  Remove-Item (Join-Path $env:TEMP $m) -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Output ($killed.Count)
`;
  const killed = Number(await ps(script)) || 0;

  const left = (await fs.readdir(TMP).catch(() => [])).filter((n) => stale.includes(n)).length;
  return { dirs: stale.length - left, procs: killed };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const raw = process.argv[2];
  const mins = raw === undefined ? 15 : Number(raw);
  const r = await reapStaleCdp({ olderThanMinutes: Number.isFinite(mins) ? mins : 15 });
  if (r.dirs === 0) {
    console.log('dsh-cdp 回收：没有需要清理的残留');
  } else {
    console.log(`dsh-cdp 回收：清掉 ${r.dirs} 个残留 profile、${r.procs} 个 chrome 进程`);
  }
}
