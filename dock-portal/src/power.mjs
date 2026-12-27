// Shared power metadata for tools and managed services.
export const POWER_META = Object.freeze({
  dsh: {
    label: 'DeepSeek Harness',
    offConfirm: '关闭后，正在使用的 DSH Web GUI 与其中运行的代理会话会立即中断。渡口 DOCK 仍会保持运行，可以稍后回来重新开启。',
  },
  'lan-tls': {
    label: '局域网 HTTPS',
    offConfirm: '关闭后，局域网 HTTPS（3443）入口将不可用，依赖它的手机语音等功能会受影响。',
  },
  wechat: {
    label: '微信桥接',
    offConfirm: '关闭后，微信里的消息将不再转交给 DSH；正在进行的微信会话会中断，后台桥接进程会退出。',
  },
  clock: {
    label: '桌面时钟',
    offConfirm: '关闭后，壁纸时钟会消失，看门狗与登录自启也会一并停用；亮度临时设置不再生效。',
  },
  lockbright: {
    label: 'LockBright',
    offConfirm: '关闭后，夜间自动调暗与早晨恢复亮度将停止，登录自启与看门狗会一并停用。如当前已调暗，会先尝试恢复亮度。',
  },
  dexcast: {
    label: 'DexCast 守门服务',
    offConfirm: '关闭后，Mate X2 将无法触发或继续 DeX 投送；后台守门服务会停止。',
  },
  sleep: {
    label: '眠声本机服务',
    offConfirm: '关闭后，本机眠声服务会停止，正在打开的页面可能无法继续保存；已存入浏览器的睡眠记录不受影响。',
  },
  spectrum: {
    label: '实时频谱仪',
    offConfirm: '关闭后，内嵌频谱仪页面将暂时不可用，你可以随时在它的设置或工具卡片上重新开启。',
  },
  updates: {
    label: '自动更新',
    offConfirm: '关闭后，每周自动更新应用和 DSH 的两个计划任务都会停用；不会执行任何升级操作，DSH 保持当前版本运行。',
  },
  ups: {
    label: 'UPS 守护',
    offConfirm: '关闭后会停用 DSH-UPS-Watcher 的登录自启与看门狗并停止监听；停电时米家不再收到 UPS 通知，UPS 本身仍会继续供电。',
  },
  lingxi: {
    label: '灵犀 LINGXI',
    offConfirm: '关闭后，灵犀会退出，DSH-Lingxi 的登录自启也会停用；桌面灵伴暂时不会再出现，直到你再次开启。',
  },
});

export const POWER_TARGETS = Object.freeze(Object.keys(POWER_META));

export function getPowerStates(runtime, options) {
  const winget = runtime.taskByName?.get('DSH-Winget-AutoUpdate');
  const dshUpdate = runtime.taskByName?.get('DSH-Auto-Update');
  return {
    dsh: Boolean(runtime.dsh?.running),
    'lan-tls': Boolean(runtime.lanTls?.running),
    wechat: Boolean(runtime.wechat?.running),
    clock: Boolean(runtime.clock?.online && runtime.clock?.hostAlive),
    lockbright: Boolean(runtime.lock?.running),
    dexcast: Boolean(runtime.dexcast?.running),
    sleep: Boolean(runtime.sleep?.running),
    spectrum: options?.spectrum?.enabled !== false,
    updates: Boolean(winget?.registered && winget?.enabled && dshUpdate?.registered && dshUpdate?.enabled),
    ups: Boolean(runtime.ups?.running),
    lingxi: Boolean(runtime.lingxi?.running),
  };
}

export function buildPowerDescriptor(targetId, runtime, options) {
  const meta = POWER_META[targetId];
  if (!meta) return null;
  const on = Boolean(getPowerStates(runtime, options)[targetId]);
  return {
    targetId,
    on,
    label: on ? '已开启' : '已关闭',
    offConfirm: meta.offConfirm,
  };
}
