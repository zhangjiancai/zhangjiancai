// 小米人在传感器（多区域版）监听。
//
// 一次批量读 33 个属性：聚合的「有人无人」(2.1) + 32 个分区 (siid 4..35, piid 1)。
// 用「分区图有没有变化」来代表「人在不在动」——
// 你坐在床上不动时，分区图是不变的；起身走动才会变。
//
// 为什么不用 `cloud device watch --follow`：它最多吃 16 个属性，33 个会被云端拒绝
// （实测 code -704083036）。批量读一次请求能拿全部，4 秒左右。

import { spawn } from 'node:child_process';
import path from 'node:path';

const CLI_REL = path.join('node_modules', '@eyaeya', 'xgg-cli', 'dist', 'cli.js');

const LABELS = (() => {
  const out = {};
  for (let n = 1; n <= 16; n++) out[n + 3] = `A-${n}`;
  for (let n = 1; n <= 16; n++) out[n + 19] = `B-${n}`;
  return out;
})();

const PROP_LIST = ['2.1', ...Object.keys(LABELS).map((siid) => `${siid}.1`)].join(',');

export function createRoomLink(rootDir, log, onChange) {
  const gw = path.join(rootDir, 'gateway');
  const cli = path.join(gw, CLI_REL);

  let child = null;
  let timer = null;
  let key = '';
  let stopping = false;
  let intervalMs = 20000;

  const state = {
    ok: false,
    value: null, // 聚合「有人无人」：0 / 1
    at: 0,
    did: null,
    error: null,
    zones: null, // { 'A-4': 1, ... }
    occupied: [], // ['A-4']
    changedAt: 0, // 分区图最近一次变化的时间
    streak: 0, // 连续「有变化」的轮询次数：翻个身是 1，起身走动才会连续 >= 2
    lastPollAt: 0,
  };

  const events = [];

  function pushEvent(value, source) {
    events.unshift({ value, at: Date.now(), source });
    if (events.length > 30) events.length = 30;
  }

  function emit(changed = false) {
    try {
      onChange({ ...state, occupied: [...state.occupied] }, changed);
    } catch (err) {
      log('[room] onChange 失败: ' + err.message);
    }
  }

  function run(args, timeoutMs = 40000) {
    return new Promise((resolve) => {
      let p;
      try {
        p = spawn(process.execPath, [cli, ...args], {
          cwd: gw,
          windowsHide: true,
          env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
        });
      } catch (err) {
        resolve({ code: -1, out: '', err: String(err) });
        return;
      }
      let out = '';
      let err = '';
      const t = setTimeout(() => {
        try {
          p.kill();
        } catch {
          /* ignore */
        }
      }, timeoutMs);
      p.stdout.setEncoding('utf8');
      p.stderr.setEncoding('utf8');
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (err += d));
      p.on('close', (code) => {
        clearTimeout(t);
        resolve({ code, out, err });
      });
      p.on('error', (e) => {
        clearTimeout(t);
        resolve({ code: -1, out, err: String(e) });
      });
    });
  }

  function parseJson(text) {
    const t = String(text || '').trim();
    if (!t) return null;
    const first = t.indexOf('{');
    const last = t.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(t.slice(first, last + 1));
      } catch {
        /* fall through */
      }
    }
    return null;
  }

  function scheduleNext() {
    if (stopping) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void pollOnce();
    }, intervalMs);
  }

  async function pollOnce() {
    if (stopping || !key) return;
    const did = state.did;

    const r = await run(['cloud', 'device', 'get', '--did', String(did), '--properties', PROP_LIST], 45000);
    const j = parseJson(r.out);

    if (!j || j.ok === false) {
      state.ok = false;
      state.error = j?.error?.message || r.err?.slice(0, 200) || '轮询失败';
      state.lastPollAt = Date.now();
      log('[room] 轮询失败: ' + state.error);
      emit(false);
      scheduleNext();
      return;
    }

    const agg = { value: state.value };
    const zones = {};
    for (const item of j.results || []) {
      if (item.status && item.status !== 'ok') continue;
      const siid = Number(item.siid);
      if (siid === 2 && Number(item.piid) === 1) agg.value = Number(item.value);
      else if (LABELS[siid] && Number(item.piid) === 1) zones[LABELS[siid]] = Number(item.value);
    }

    const prevKey = state.zones ? Object.keys(state.zones).sort().map((k) => `${k}:${state.zones[k]}`).join(',') : '';
    const nextKey = Object.keys(zones).sort().map((k) => `${k}:${zones[k]}`).join(',');
    const changed = prevKey !== '' && prevKey !== nextKey;

    if (prevKey === '') {
      // 第一次拿到数据：把「静止起点」定在现在
      state.changedAt = Date.now();
      state.streak = 0;
    } else if (changed) {
      const before = new Set(state.occupied);
      const after = Object.keys(zones).filter((k) => zones[k] === 1);
      const moved = after.filter((k) => !before.has(k)).join(',') || '离开';
      state.changedAt = Date.now();
      state.streak = Math.min(9, state.streak + 1);
      log(`[room] 分区变化: ${moved}（连续 ${state.streak} 次）`);
      pushEvent(1, 'zone');
    } else {
      state.streak = 0;
    }

    state.ok = true;
    state.error = null;
    state.value = agg.value;
    state.zones = zones;
    state.occupied = Object.keys(zones).filter((k) => zones[k] === 1);
    state.at = Date.now();
    state.lastPollAt = state.at;

    emit(changed);
    scheduleNext();
  }

  function stop() {
    stopping = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    key = '';
    state.ok = false;
    state.zones = null;
    state.occupied = [];
  }

  /** 配置变了就重启轮询；没变则什么都不做 */
  function ensure(linkage) {
    const wantKey = linkage?.enabled && linkage?.did ? `${linkage.did}` : '';
    if (wantKey === key && (wantKey !== '' || child === null)) {
      if (wantKey && !timer) scheduleNext();
      return;
    }

    stop();
    stopping = false;
    if (!wantKey) {
      log('[room] 联动已关闭');
      emit(false);
      return;
    }

    key = wantKey;
    state.did = linkage.did;
    intervalMs = Math.min(120000, Math.max(5000, (Number(linkage.pollSeconds) || 20) * 1000));
    log(`[room] 开始监听 ${wantKey}（每 ${intervalMs / 1000} 秒批量读 33 个属性）`);
    void pollOnce();
  }

  return {
    ensure,
    stop,
    state,
    events: () => events,
    markTest: (value) => pushEvent(value, 'test'),
  };
}
