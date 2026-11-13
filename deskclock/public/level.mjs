// 共享逻辑：服务端与浏览器都用这一份。
// 纯函数，无依赖。

export const DEFAULTS = {
  version: 1,

  // ---- 外观 ----
  color: '#ff8a3d', // 主色（白天）
  nightColor: '#ff3f1d', // 夜间色（低亮度时自动过渡到它）
  glow: 0.85, // 光晕强度 0 .. 1.6
  style: 'segment', // segment = 七段数码管 | font = 字体排印
  fontFamily: '"Segoe UI Variable Display", Bahnschrift, "Segoe UI", sans-serif',
  thickness: 0.12, // 数码管笔画粗细（相对字高）
  showSeconds: true,
  secondsDim: 0.62, // 秒的亮度（相对），1 = 和时分一样亮
  hourFormat: 24, // 24 | 12
  showDate: false, // 是否在下方显示日期
  colonBlink: true,

  // ---- 亮度 ----
  dimming: {
    mode: 'schedule', // schedule = 按时间表 | fixed = 固定
    fixedLevel: 0.8,
    colorShift: true, // 变暗时颜色向 nightColor 过渡
    schedule: {
      easing: 'cosine', // cosine | linear
      points: [
        { time: '06:30', level: 0.16 },
        { time: '07:30', level: 0.55 },
        { time: '09:00', level: 0.9 },
        { time: '12:00', level: 1.0 },
        { time: '19:00', level: 0.85 },
        { time: '21:30', level: 0.42 },
        { time: '23:00', level: 0.22 },
        { time: '00:30', level: 0.14 },
        { time: '02:00', level: 0.07 },
      ],
    },
  },

  // ---- 动画 ----
  motion: {
    fadeMs: 220, // 数字切换时的逐段渐隐时长，0 = 瞬间切换
    colonStyle: 'blink', // blink = 硬闪 | breath = 缓慢呼吸
    colonFadeMs: 0, // 冒号明暗的过渡时长（0 = 硬闪，最省电）
  },

  // ---- 活跃保持 ----
  // 用系统空闲时间（GetLastInputInfo）判断人还在不在电脑前。
  // 深夜时间表已经压得很暗，但只要还在敲键盘/动鼠标，就至少保持 activeFloor。
  presence: {
    enabled: true,
    activeMinutes: 3, // 这么久内有输入就算「在」
    activeFloor: 0.3, // 在的时候的亮度下限
  },

  // ---- 房间联动（米家人在传感器 → 时钟亮度） ----
  linkage: {
    enabled: false,
    did: '', // 设备 DID
    siid: 2,
    piid: 1,
    occupiedValue: 1, // 这个值代表「有人」
    occupiedLevel: 0.45, // 有人在时的亮度下限
    pollSeconds: 20, // 批量读一次间隔（读聚合 + 32 个分区）
    // 兜底窗口：监听进程万一僵死（不退出也不推送）时，多久之后不再相信最后一次的值。
    // 注意不能用它做常规判断 —— watch 只在值变化时推送，人一直待在屋里就没有事件。
    staleMinutes: 720,
  },

  // ---- 睡眠联动（小米手表 / 小米运动健康） ----
  // sleep = { sleepIn, sleepOut } 由服务端从手表读回，单位毫秒时间戳。
  sleep: {
    enabled: true,
    sleepLevel: 0.03, // 睡着期间的亮度
    graceMinutes: 20, // 入睡后多久开始压暗（避免刚躺下就黑屏）
    wakeRampMinutes: 25, // 起床后多久渐亮到正常
    // 没有手表数据时，用「房间无人 + 键鼠空闲」自己推断睡眠
    infer: {
      enabled: true,
      from: '22:00', // 只有这个时间段内才可能判定为入睡
      to: '10:00',
      onsetMinutes: 45, // 连续这么久没有任何活动就认为睡着了
      wakeSeconds: 60, // 重新出现活动多久算醒了
    },
  },

  // ---- 房间分区标定（人在传感器 Pro 的 32 个格子） ----
  // 标定后：只有「床」的格子有人，才可能判定为睡着
  zones: {
    bed: [], // 例如 ['A-7']
    hall: [], // 走道/门口，有人代表起来走动
  },

  // ---- 防烧屏 ----
  burnin: {
    drift: { enabled: true, amplitudeX: 14, amplitudeY: 9, periodMinutes: 11 },
    blank: { enabled: false, from: '01:30', to: '06:30', wakeOnInput: true },
    pulse: { enabled: false, amount: 0.05, periodSeconds: 9 },
  },
};

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const clamp01 = (v) => clamp(v, 0, 1);

export function parseHM(str) {
  if (typeof str !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(str.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 24 || mi > 59) return null;
  return (h % 24) * 60 + mi;
}

export function formatHM(mins) {
  const m = ((Math.round(mins) % 1440) + 1440) % 1440;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

/** 判断 nowMin 是否落在 [fromMin, toMin) 区间内，支持跨零点 */
export function inTimeWindow(nowMin, fromMin, toMin) {
  if (fromMin === toMin) return false;
  if (fromMin < toMin) return nowMin >= fromMin && nowMin < toMin;
  return nowMin >= fromMin || nowMin < toMin;
}

/** 按时间表把当前时刻插值成亮度 0..1 */
export function computeLevel(schedule, date = new Date()) {
  const pts = (schedule?.points || [])
    .map((p) => ({ m: parseHM(p.time), v: clamp01(Number(p.level)) }))
    .filter((p) => p.m !== null && Number.isFinite(p.v))
    .sort((a, b) => a.m - b.m);
  if (!pts.length) return 1;
  if (pts.length === 1) return pts[0].v;

  const now = date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;

  let i = 0;
  while (i < pts.length && pts[i].m <= now) i++;
  const prev = pts[(i - 1 + pts.length) % pts.length];
  const next = pts[i % pts.length];

  let span = next.m - prev.m;
  if (span <= 0) span += 1440;
  let d = now - prev.m;
  if (d < 0) d += 1440;

  const t = span > 0 ? clamp01(d / span) : 0;
  const eased = schedule?.easing === 'linear' ? t : 0.5 - 0.5 * Math.cos(Math.PI * t);
  return prev.v + (next.v - prev.v) * eased;
}

/**
 * 计算此刻应使用的亮度（含手动 override / 黑屏时段）。
 * nowMs 用于判断 override 是否过期、是否刚被唤醒。
 */
export function effectiveLevel(cfg, date, override, nowMs = Date.now(), wakeUntil = 0, presence = null, room = null, sleep = null) {
  const dim = cfg.dimming || DEFAULTS.dimming;
  const hasOverride = !!override && Number.isFinite(override.level) && override.until > nowMs;

  let level;
  if (hasOverride) {
    level = clamp01(override.level);
  } else if (dim.mode === 'fixed') {
    level = clamp01(dim.fixedLevel);
  } else {
    level = computeLevel(dim.schedule, date);
  }

  // 手动覆盖优先于所有自动信号：你点了 3% 就是 3%
  if (!hasOverride) {
    level = applyPresence(cfg, level, presence, nowMs);
    const occupied = roomOccupied(cfg, room, nowMs);
    if (occupied) {
      level = Math.max(level, clamp01(Number(cfg.linkage.occupiedLevel) || 0));
    }

    // 睡眠窗口最后生效：
    //   睡着时压到 sleepLevel（但如果房间有人/键鼠在动，说明你醒了，就不压）
    //   起床后按 wakeRampMinutes 渐亮
    const sp = sleepPhase(cfg, sleep, nowMs);
    if (sp) {
      if (sp.phase === 'waking') {
        level = Math.max(level, sp.level);
      } else if (!occupied && !presenceActive(cfg, presence, nowMs)) {
        level = Math.min(level, sp.level);
      }
    }
  }

  const blank = cfg.burnin?.blank;
  if (blank?.enabled) {
    const from = parseHM(blank.from);
    const to = parseHM(blank.to);
    if (from !== null && to !== null) {
      const nowMin = date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60;
      if (inTimeWindow(nowMin, from, to) && nowMs > wakeUntil) level = 0;
    }
  }
  return clamp01(level);
}

/**
 * 「人还在电脑前」判定。
 * presence = { idleSeconds, at }，由宿主进程每 15 秒上报一次。
 * 数据超过 90 秒没更新就视为过期，不参与判断（比如宿主退出了）。
 */
export function presenceActive(cfg, presence, nowMs) {
  const p = cfg.presence;
  if (!p?.enabled || !presence) return false;
  if (!Number.isFinite(presence.idleSeconds)) return false;

  const age = nowMs - (presence.at || 0);
  if (age > 90_000 || age < -90_000) return false;

  const windowSec = clamp(Number(p.activeMinutes) || 3, 0.5, 120) * 60;
  return presence.idleSeconds <= windowSec;
}

export function applyPresence(cfg, level, presence, nowMs) {
  if (!presenceActive(cfg, presence, nowMs)) return level;
  return Math.max(level, clamp01(Number(cfg.presence?.activeFloor) || 0));
}

/** 低亮度时把主色推向夜间色 */
export function effectiveColor(cfg, level) {
  const base = cfg.color || DEFAULTS.color;
  if (!cfg.dimming?.colorShift) return base;
  const shift = clamp01((0.5 - level) / 0.5);
  if (shift <= 0.001) return base;
  return blendHex(base, cfg.nightColor || DEFAULTS.nightColor, shift);
}

/**
 * 推断睡眠：夜间窗口内连续多久没活动就该判定为睡着。
 * 抽成纯函数，便于单元测试。
 */
export function inferSleepDecision(inf, idleMinutes, nowMinutes) {
  if (!inf?.enabled) return false;
  const from = parseHM(inf.from);
  const to = parseHM(inf.to);
  if (from === null || to === null) return false;
  if (!inTimeWindow(nowMinutes, from, to)) return false;
  const onset = clamp(Number(inf.onsetMinutes) || 45, 5, 240);
  return idleMinutes >= onset;
}

/**
 * 根据手表睡眠记录判断此刻处于什么阶段。
 * 返回 { phase: 'asleep'|'waking', level } 或 null（不在睡眠相关时段）。
 */
export function sleepPhase(cfg, sleep, nowMs) {
  const s = cfg.sleep;
  if (!s?.enabled || !sleep) return null;

  const inMs = Number(sleep.sleepIn);
  if (!Number.isFinite(inMs) || nowMs < inMs) return null;

  const grace = clamp(Number(s.graceMinutes) ?? 20, 0, 180) * 60_000;
  const ramp = clamp(Number(s.wakeRampMinutes) ?? 25, 0, 180) * 60_000;
  const sleepLevel = clamp01(Number(s.sleepLevel) ?? 0.03);

  const outMs = Number(sleep.sleepOut);
  // 推断模式：还不知道什么时候醒，就一直算睡着（最多认 48 小时，防止陈旧数据卡死）
  if (!Number.isFinite(outMs) || outMs <= 0) {
    if (nowMs - inMs > 48 * 3600_000) return null;
    return nowMs >= inMs + grace ? { phase: 'asleep', level: sleepLevel } : null;
  }

  if (outMs <= inMs) return null;
  if (nowMs > outMs + 6 * 3600_000) return null;

  if (nowMs >= inMs + grace && nowMs <= outMs) {
    return { phase: 'asleep', level: sleepLevel };
  }
  if (nowMs > outMs && nowMs < outMs + ramp) {
    const t = clamp01((nowMs - outMs) / Math.max(1, ramp));
    const eased = 0.5 - 0.5 * Math.cos(Math.PI * t);
    return { phase: 'waking', level: sleepLevel + (1 - sleepLevel) * eased };
  }
  return null;
}

/**
 * 米家人在传感器是否报「有人」。
 * room = { ok, value, at }，由服务端的长驻监听进程维护。
 *
 * 关键：watch 是「初始快照 + 变化才推」，人一直在屋里就没有事件。
 * 所以存活判断看的是 ok（进程活着 = 数据可信），而不是时间戳。
 * at 只用作极长的兜底窗口，防止进程僵死。
 */
export function roomOccupied(cfg, room, nowMs) {
  const link = cfg.linkage;
  if (!link?.enabled || !link.did || !room) return false;
  if (room.ok === false) return false;
  if (!Number.isFinite(room.value)) return false;

  const stale = clamp(Number(link.staleMinutes) || 720, 10, 1440) * 60_000;
  const age = nowMs - (room.at || 0);
  if (age > stale) return false;

  return Number(room.value) === Number(link.occupiedValue);
}

export function hexToRgb(hex) {  let h = String(hex || '').trim().replace(/^#/, '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return { r: 255, g: 138, b: 61 };
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

export function rgbToHex({ r, g, b }) {
  const f = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return '#' + f(r) + f(g) + f(b);
}

export function blendHex(a, b, t) {
  const A = hexToRgb(a);
  const B = hexToRgb(b);
  const k = clamp01(t);
  return rgbToHex({
    r: A.r + (B.r - A.r) * k,
    g: A.g + (B.g - A.g) * k,
    b: A.b + (B.b - A.b) * k,
  });
}

export function deepMerge(base, patch) {
  if (Array.isArray(patch)) return patch.slice();
  if (patch === null || typeof patch !== 'object') return patch;
  const out = Array.isArray(base) ? base.slice() : { ...(base || {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) out[k] = v.slice();
    else if (v && typeof v === 'object') out[k] = deepMerge(out[k], v);
    else out[k] = v;
  }
  return out;
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

/** 把不可信配置收敛到安全范围，防止一个坏值把屏幕搞炸 */
export function sanitizeConfig(input) {
  const cfg = deepMerge(structuredClone(DEFAULTS), input || {});

  if (!HEX_RE.test(cfg.color)) cfg.color = DEFAULTS.color;
  if (!HEX_RE.test(cfg.nightColor)) cfg.nightColor = DEFAULTS.nightColor;

  cfg.glow = clamp(Number(cfg.glow) || 0, 0, 1.6);
  cfg.thickness = clamp(Number(cfg.thickness) || 0.12, 0.06, 0.32);
  cfg.secondsDim = clamp(Number(cfg.secondsDim) || 0.62, 0.1, 1);
  cfg.hourFormat = Number(cfg.hourFormat) === 12 ? 12 : 24;
  cfg.style = cfg.style === 'font' ? 'font' : 'segment';
  cfg.fontFamily = String(cfg.fontFamily || DEFAULTS.fontFamily).slice(0, 200);

  cfg.dimming = cfg.dimming || {};
  cfg.dimming.mode = cfg.dimming.mode === 'fixed' ? 'fixed' : 'schedule';
  cfg.dimming.fixedLevel = clamp01(Number(cfg.dimming.fixedLevel));
  cfg.dimming.colorShift = !!cfg.dimming.colorShift;

  const pts = (cfg.dimming.schedule?.points || [])
    .map((p) => ({ time: formatHM(parseHM(p.time) ?? -1), level: clamp01(Number(p.level)) }))
    .filter((p) => /^\d{2}:\d{2}$/.test(p.time) && Number.isFinite(p.level));
  cfg.dimming.schedule = cfg.dimming.schedule || {};
  cfg.dimming.schedule.easing = cfg.dimming.schedule.easing === 'linear' ? 'linear' : 'cosine';
  cfg.dimming.schedule.points = (pts.length ? pts : structuredClone(DEFAULTS.dimming.schedule.points)).slice(0, 48);

  cfg.motion = cfg.motion || {};
  cfg.motion.fadeMs = clamp(Number(cfg.motion.fadeMs) || 0, 0, 1500);
  cfg.motion.colonFadeMs = clamp(Number(cfg.motion.colonFadeMs) || 0, 0, 800);
  cfg.motion.colonStyle = cfg.motion.colonStyle === 'breath' ? 'breath' : 'blink';

  cfg.presence = cfg.presence || {};
  cfg.presence.enabled = cfg.presence.enabled !== false;
  cfg.presence.activeMinutes = clamp(Number(cfg.presence.activeMinutes) || 3, 0.5, 120);
  cfg.presence.activeFloor = clamp01(Number(cfg.presence.activeFloor) || 0);

  cfg.linkage = cfg.linkage || {};
  cfg.linkage.enabled = !!cfg.linkage.enabled;
  cfg.linkage.did = String(cfg.linkage.did || '').slice(0, 80);
  cfg.linkage.siid = clamp(Number(cfg.linkage.siid) || 2, 0, 64);
  cfg.linkage.piid = clamp(Number(cfg.linkage.piid) || 1, 0, 64);
  cfg.linkage.occupiedValue = Number(cfg.linkage.occupiedValue);
  if (!Number.isFinite(cfg.linkage.occupiedValue)) cfg.linkage.occupiedValue = 1;
  cfg.linkage.occupiedLevel = clamp01(Number(cfg.linkage.occupiedLevel) || 0.45);
  cfg.linkage.pollSeconds = clamp(Number(cfg.linkage.pollSeconds) || 20, 5, 120);
  cfg.linkage.staleMinutes = clamp(Number(cfg.linkage.staleMinutes) || 720, 10, 1440);

  cfg.sleep = cfg.sleep || {};
  cfg.sleep.enabled = cfg.sleep.enabled !== false;
  cfg.sleep.sleepLevel = clamp01(Number(cfg.sleep.sleepLevel) ?? 0.03);
  cfg.sleep.graceMinutes = clamp(Number(cfg.sleep.graceMinutes) ?? 20, 0, 180);
  cfg.sleep.wakeRampMinutes = clamp(Number(cfg.sleep.wakeRampMinutes) ?? 25, 0, 180);

  cfg.sleep.infer = cfg.sleep.infer || {};
  cfg.sleep.infer.enabled = cfg.sleep.infer.enabled !== false;
  cfg.sleep.infer.from = formatHM(parseHM(cfg.sleep.infer.from) ?? 22 * 60);
  cfg.sleep.infer.to = formatHM(parseHM(cfg.sleep.infer.to) ?? 10 * 60);
  cfg.sleep.infer.onsetMinutes = clamp(Number(cfg.sleep.infer.onsetMinutes) ?? 45, 5, 240);
  cfg.sleep.infer.wakeSeconds = clamp(Number(cfg.sleep.infer.wakeSeconds) ?? 60, 5, 600);

  cfg.zones = cfg.zones || {};
  const zoneList = (v) =>
    (Array.isArray(v) ? v : [])
      .map((x) => String(x).toUpperCase())
      .filter((x) => /^[AB]-(1[0-6]|[1-9])$/.test(x))
      .slice(0, 32);
  cfg.zones.bed = zoneList(cfg.zones.bed);
  cfg.zones.hall = zoneList(cfg.zones.hall);

  cfg.burnin = cfg.burnin || {};
  const d = cfg.burnin.drift || {};
  d.enabled = !!d.enabled;
  d.amplitudeX = clamp(Number(d.amplitudeX) || 0, 0, 60);
  d.amplitudeY = clamp(Number(d.amplitudeY) || 0, 0, 60);
  d.periodMinutes = clamp(Number(d.periodMinutes) || 11, 1, 240);
  cfg.burnin.drift = d;

  const blank = cfg.burnin.blank || {};
  blank.enabled = !!blank.enabled;
  blank.from = formatHM(parseHM(blank.from) ?? parseHM(DEFAULTS.burnin.blank.from));
  blank.to = formatHM(parseHM(blank.to) ?? parseHM(DEFAULTS.burnin.blank.to));
  blank.wakeOnInput = blank.wakeOnInput !== false;
  cfg.burnin.blank = blank;

  const pulse = cfg.burnin.pulse || {};
  pulse.enabled = !!pulse.enabled;
  pulse.amount = clamp(Number(pulse.amount) || 0, 0, 0.4);
  pulse.periodSeconds = clamp(Number(pulse.periodSeconds) || 9, 2, 120);
  cfg.burnin.pulse = pulse;

  return cfg;
}
