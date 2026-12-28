// Siri · mock.js
// 经典脚本；对外挂载 window.SiriMock。
(() => {
  'use strict';
// 仅当 window.siri 不存在时启用：纯浏览器预览 / 截图用，行为与 main.cjs 的对外契约一致。
// 不访问网络；回答均为内置演示文案；「朗读」由 voice.js 的合成包络驱动（不发声）。

const MOCK_TRANSCRIPTS = [
  '今晚适合做点什么？',
  '怎么把脑子里乱糟糟的思绪理一理？',
  '黑洞并合的时候，会发生什么？',
];

const CANNED = [
  {
    test: /^(你好|您好|嗨|hi|hello|在吗|早上好|上午好|中午好|下午好|晚上好|晚安)[呀啊。！!~～\s]*$/i,
    text: '我在。\n\n我是一点住在你屏幕边缘的光。你可以问我任何事——今天的天气、一道想不通的题，或者只是想把心里的事理一理。',
  },
  {
    test: /你是谁|你叫什么|介绍.*(自己|Siri)|名字/,
    text: '我是Siri，一点会呼吸的光。\n\n我借 DeepSeek Harness 的思绪来回答你的问题，也借你的声音和目光醒来。平时我就安静地待在屏幕边缘，你唤我一声，我便展开这片心语幕。',
  },
  {
    test: /天气|下雨|温度|冷不冷|热不热/,
    text: '我还没有连上天气服务，所以看不到窗外的云。\n\n不过，若你愿意，可以告诉我此刻的天色——我来替你想想，今天适合做点什么。',
  },
  {
    test: /黑洞|宇宙|引力波|时空/,
    text: '可以把黑洞想象成时空里一口极深的井。\n\n恒星燃尽后，若核心留下的质量足够大，引力会一路把物质压进一个连光也逃不出的边界——事件视界。\n\n两颗黑洞相遇时，会先绕彼此旋转，把时空搅出涟漪，最后并合成一颗更安静的黑洞，把缺失的质量化作引力波，向宇宙深处传去。',
  },
  {
    test: /三句话|冷知识|有趣|知识/,
    text: '章鱼有三颗心脏，两套循环系统会轮换工作。\n\n它们血液里的携氧蛋白是血蓝蛋白，含铜，所以血液是淡蓝色。\n\n更奇妙的是，在深海的冷水里，这种缓慢的蓝色循环反而足够高效。',
  },
  {
    test: /理一理|思路|焦虑|难过|好烦|很累|压力|思绪/,
    text: '好，我们慢慢来。\n\n先不用急着解决所有事。把此刻最让你挂心的那一件说出来，剩下的我们先放在一旁。\n\n可以试着回答三个小问题：它是什么？最坏会怎样？今天能迈出的最小一步是什么？',
  },
  {
    test: /做点什么|建议|今晚|周末|推荐|无聊|值得记住/,
    text: '今晚可以给自己留二十分钟，做一件「没有用」的事。\n\n比如泡一杯热茶，把手机放到另一个房间，读几页一直想读却没翻开的书。\n\n如果思绪太满，就把明天最想完成的一件事写在纸上，其余的交给明天。',
  },
];

function cannedReply(input) {
  const text = String(input || '').trim();
  for (const item of CANNED) if (item.test.test(text)) return item.text;
  const short = text.length > 22 ? text.slice(0, 22) + '…' : text;
  return `我听见了。\n\n关于「${short}」，我想先给你一个不着急的答案：把问题拆小，先看清它真正问的是什么，再找一个现在就能验证的小步骤。\n\n你愿意的话，可以再多告诉我一点——我会顺着你的话往下想。`;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Siri 2.2 动效节奏（与 src/main/core/config.cjs 同值；仅设计预览/mock 用）。
const MOTION_PRESETS = [
  { key: 'normal', label: '标准', scale: 1.0 },
  { key: 'gentle', label: '舒缓', scale: 1.4 },
  { key: 'slow', label: '很慢', scale: 1.9 },
  { key: 'slowest', label: '极慢', scale: 2.8 },
];
const MOTION_BASE_TIMING = {
  flightMs: 3400, flightDelayMs: 420, relaunchBirthDelayMs: 900,
  relaunchFlightMs: 3200, windowShrinkDelayMs: 680, orbFadeMs: 1800,
  panelAutoHideMs: 12000, orbAutoHideMs: 45000,
};
const MOTION_TIMING_KEYS = ['flightMs', 'flightDelayMs', 'relaunchBirthDelayMs', 'relaunchFlightMs', 'windowShrinkDelayMs', 'orbFadeMs'];

// Siri 2.4 · mock settings contract (mirrors the real main IPC payloads).
const MOCK_TTS_DEFAULT = Object.freeze({
  mode: 'auto', edgeVoice: 'zh-CN-XiaoxiaoNeural', localVoice: 'Microsoft Huihui Desktop',
  rate: 0.93, pitchHz: 0, volume: 1.0,
});
const MOCK_TTS_MODES = [
  { id: 'auto', label: '自动', hint: '在线神经音色优先；失败时回退本机语音' },
  { id: 'edge', label: '仅在线神经', hint: '只用在线神经音色；失败不朗读，不会降级成机器人声' },
  { id: 'local', label: '本机语音', hint: '离线可用；音色取决于 Windows 已安装语音' },
];
const MOCK_EDGE_VOICES = [
  { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 温暖自然', locale: 'zh-CN', gender: '女', hint: '在线神经音色' },
  { id: 'zh-CN-XiaoyiNeural', label: '晓伊 · 活泼清亮', locale: 'zh-CN', gender: '女', hint: '在线神经音色' },
  { id: 'zh-CN-YunjianNeural', label: '云健 · 沉稳有力', locale: 'zh-CN', gender: '男', hint: '在线神经音色' },
  { id: 'zh-CN-YunxiNeural', label: '云希 · 清朗少年', locale: 'zh-CN', gender: '男', hint: '在线神经音色' },
  { id: 'zh-CN-YunyangNeural', label: '云扬 · 专业播音', locale: 'zh-CN', gender: '男', hint: '在线神经音色' },
  { id: 'zh-CN-YunxiaNeural', label: '云夏 · 天真童声', locale: 'zh-CN', gender: '男', hint: '在线神经音色' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', label: '晓北 · 东北口音', locale: 'zh-CN', gender: '女', hint: '在线神经音色' },
  { id: 'zh-CN-shaanxi-XiaoniNeural', label: '晓妮 · 陕西口音', locale: 'zh-CN', gender: '女', hint: '在线神经音色' },
  { id: 'zh-TW-HsiaoChenNeural', label: '晓臻 · 台湾温柔', locale: 'zh-TW', gender: '女', hint: '在线神经音色' },
  { id: 'zh-TW-HsiaoYuNeural', label: '晓雨 · 台湾清甜', locale: 'zh-TW', gender: '女', hint: '在线神经音色' },
  { id: 'zh-TW-YunJheNeural', label: '云哲 · 台湾沉稳', locale: 'zh-TW', gender: '男', hint: '在线神经音色' },
  { id: 'zh-HK-HiuMaanNeural', label: '晓曼 · 粤语温柔', locale: 'zh-HK', gender: '女', hint: '在线神经音色' },
  { id: 'zh-HK-HiuGaaiNeural', label: '晓佳 · 粤语清亮', locale: 'zh-HK', gender: '女', hint: '在线神经音色' },
  { id: 'zh-HK-WanLungNeural', label: '云龙 · 粤语男声', locale: 'zh-HK', gender: '男', hint: '在线神经音色' },
];
const MOCK_LOCAL_VOICES = [
  { id: 'Microsoft Huihui Desktop', label: '慧慧 · 本机', locale: 'zh-CN', gender: '女', hint: 'Windows 中文语音' },
  { id: 'Microsoft Zira Desktop', label: 'Zira · 本机', locale: 'en-US', gender: '女', hint: 'Windows 英语语音' },
  { id: 'Microsoft David Desktop', label: 'David · 本机', locale: 'en-US', gender: '男', hint: 'Windows 英语语音' },
];
const MOCK_WAKE_VARIANTS = [
  { id: 'base', label: '标准 18 个发音', keywordsCount: 18 },
  { id: 'prefix_sir', label: '18 个发音 + sir 前缀', keywordsCount: 18 },
];

// Siri 2.5 · personal wake learning + fixed phrase action mock defaults.
const MOCK_LEARN_SCENARIOS = [
  { id: 'normal', label: '平常叫一声', hint: '安静时，用平时说话的音量叫一声「Siri」。' },
  { id: 'soft', label: '小声叫', hint: '压低声音，像夜里轻轻叫它一声。' },
  { id: 'far', label: '隔远一点', hint: '离开电脑一两步，或转头朝远处叫「Siri」。' },
  { id: 'fast', label: '着急时叫', hint: '语速快一点、连着叫一声「Siri」。' },
  { id: 'slow', label: '慢一点叫', hint: '放松、拖长一点地叫「Siri」。' },
  { id: 'tired', label: '刚睡醒叫', hint: '用慵懒、含糊一点的声音叫「Siri」。' },
  { id: 'bright', label: '提高音调', hint: '开心一点、提高音调叫一声「Siri」。' },
  { id: 'noisy', label: '有背景声时叫', hint: '开着音乐或电视（或旁边有人说话）时，再叫「Siri」。' },
  { id: 'walking', label: '走动着叫', hint: '边走边叫，或身体晃动时叫「Siri」。' },
];
const MOCK_PHRASE_DEFAULT_ACTIONS = [
  {
    id: 'hide', label: '退下 · 隐藏助手', reply: '好的，我先退下。',
    description: '说这句话时，Siri 会先应一声，再把面板和光珠整个藏起来。之后叫 Siri、点托盘或渡口 DOCK 都能召回。',
    defaults: ['退下', '没事了', '先退下吧', '你退下吧'],
  },
  {
    id: 'openSettings', label: '打开 Siri 设置', reply: '好的，设置打开了。',
    description: '应一声后直接打开设置界面，方便调整唤醒、朗读和短语。',
    defaults: ['打开 Siri 设置', '打开设置界面'],
  },
  {
    id: 'newConversation', label: '开始新对话', reply: '好，我们重新开始。',
    description: '把当前这段对话收起来，从一句新的问候重新开始。',
    defaults: ['开始新对话', '新对话'],
  },
];

function mockPhraseKey(value) {
  return String(value == null ? '' : value).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}
function mockPhraseMatchKey(value) {
  // Whole-sentence matching also ignores common Chinese sentence-final modal
  // particles (吧/啦/呀/啊/嘛/哦/呗), while duplicate storage stays compact-only.
  return mockPhraseKey(value).replace(/[吧啦呀啊嘛哦呗]+$/u, '');
}

/** A gently decaying 16 kHz mono PCM16 WAV so mock preview exercises the real WebAudio path. */
function buildMockPreviewWav({ durationSec = 0.95, baseHz = 330 } = {}) {
  const sampleRate = 16000;
  const total = Math.floor(sampleRate * durationSec);
  const buffer = new ArrayBuffer(44 + total * 2);
  const view = new DataView(buffer);
  const text = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, 36 + total * 2, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, total * 2, true);
  const samples = new Int16Array(buffer, 44, total);
  for (let i = 0; i < total; i++) {
    const t = i / sampleRate;
    const envelope = Math.min(1, i / (sampleRate * 0.035)) * Math.exp(-2.2 * t);
    const vibrato = Math.sin(2 * Math.PI * 4.2 * t) * 7;
    const sample = 0.23 * envelope * (Math.sin(2 * Math.PI * (baseHz + vibrato) * t) + 0.28 * Math.sin(2 * Math.PI * (baseHz * 2.01) * t));
    samples[i] = Math.max(-1, Math.min(1, sample)) * 0x7fff;
  }
  return new Uint8Array(buffer);
}

function mockPcmBytes(value) {
  if (value == null) return 0;
  if (typeof value === 'string') {
    try { return atob(value).length; } catch { return 0; }
  }
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (value instanceof ArrayBuffer) return value.byteLength;
  return 0;
}

function createMockBridge() {
  const listeners = new Set();
  const timers = new Set();
  let expanded = false;
  let autoSpeak = true;
  let motionPresetKey = 'slow';
  let seq = 0;
  let activeAsk = null;
  let nextTranscript = 0;
  let lastTranscribePayload = null;
  let closed = false;
  let hidden = false;
  // --- Siri 2.4 settings state ---
  let ttsSettings = { ...MOCK_TTS_DEFAULT };
  let wakeProfile = {
    threshold: 0.15, variantSet: 'base', variantLabel: '标准 18 个发音', keywordsCount: 18,
    updatedAt: null, rounds: 0, stats: null,
  };
  let wakeHistory = [];
  let settingsDelay = 90;
  let calibrateDelay = 1400;
  let previewDelay = 55;
  let previewSeq = 0;
  let learnDelay = 320;
  let phraseDelay = 60;
  let historyDelay = 60;
  const failNextMap = new Map();
  // --- Siri 2.5 settings state ---
  let phraseValues = Object.fromEntries(MOCK_PHRASE_DEFAULT_ACTIONS.map((action) => [action.id, [...action.defaults]]));
  let learnedSamples = [];
  let learnSeq = 0;
  let personalAutoCollect = true;
  let personalUpdatedAt = null;
  let personalGateThreshold = null;
  let personalIntraMin = null;
  let personalIntraMedian = null;
  let personalNegativeMax = null;
  let personalInconsistent = false;
  let voiceHistoryMissing = false;
  let voiceHistory = {
    enabled: true,
    dir: 'C:\\Users\\zjc20\\AppData\\Roaming\\Siri\\voice-history',
    interactions: 3,
    learning: 2,
    bytes: 1887436,
    maxInteractions: 200,
    maxLearning: 100,
  };

  const emit = (evt) => {
    for (const fn of [...listeners]) {
      try { fn(evt); } catch (error) { console.error('[mock] listener failed', error); }
    }
  };
  const later = (fn, ms) => {
    const id = setTimeout(() => { timers.delete(id); if (!closed) fn(); }, ms);
    timers.add(id);
    return id;
  };
  const clearTimers = () => { for (const id of timers) clearTimeout(id); timers.clear(); };

  const ttsView = () => ({
    ...ttsSettings,
    modes: MOCK_TTS_MODES.map((m) => ({ ...m })),
    voices: {
      edge: MOCK_EDGE_VOICES.map((v) => ({ ...v })),
      local: MOCK_LOCAL_VOICES.map((v) => ({ ...v })),
    },
  });
  const wakeView = () => ({
    engine: 'sherpa-onnx-kws',
    model: 'sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20',
    ...wakeProfile,
    profileThreshold: wakeProfile.threshold,
    threshold: wakeProfile.threshold,
    effectiveThreshold: personalView().active ? Math.min(wakeProfile.threshold, 0.10) : wakeProfile.threshold,
    defaultThreshold: 0.15,
    ready: true,
    state: 'ready',
    variantSets: MOCK_WAKE_VARIANTS.map((v) => ({ ...v })),
    history: wakeHistory.map((h) => ({ ...h })),
    personal: personalView(),
    scenarios: MOCK_LEARN_SCENARIOS.map((s) => ({ ...s })),
  });
  const phraseView = () => {
    const actions = MOCK_PHRASE_DEFAULT_ACTIONS.map((action) => {
      const phrases = [...(phraseValues[action.id] || [])];
      return {
        id: action.id, label: action.label, description: action.description, reply: action.reply,
        defaults: [...action.defaults], phrases,
      };
    });
    return { values: Object.fromEntries(actions.map((a) => [a.id, [...a.phrases]])), actions };
  };
  const voiceHistoryView = () => ({
    enabled: !!voiceHistory.enabled,
    dir: String(voiceHistory.dir || ''),
    interactions: Math.max(0, Number(voiceHistory.interactions) || 0),
    learning: Math.max(0, Number(voiceHistory.learning) || 0),
    entries: Math.max(0, Number(voiceHistory.interactions) || 0) + Math.max(0, Number(voiceHistory.learning) || 0),
    bytes: Math.max(0, Number(voiceHistory.bytes) || 0),
    maxInteractions: Math.max(1, Number(voiceHistory.maxInteractions) || 200),
    maxLearning: Math.max(1, Number(voiceHistory.maxLearning) || 100),
  });
  function personalView() {
    const positiveSamples = learnedSamples.filter((s) => s.kind === 'positive');
    const negativeSamples = learnedSamples.filter((s) => s.kind === 'negative');
    const scenariosCovered = [...new Set(positiveSamples.filter((s) => s.source === 'scene').map((s) => s.scenario))];
    const positiveCount = positiveSamples.length;
    const negativeCount = negativeSamples.length;
    const enough = positiveCount >= 3 && scenariosCovered.length >= 2;
    const inconsistent = enough && personalInconsistent;
    const active = enough && !personalInconsistent;
    const quality = active ? 'active' : (enough ? 'inconsistent' : 'insufficient');
    return {
      active, quality, positives: positiveCount, negatives: negativeCount,
      coveredCount: scenariosCovered.length, scenariosCovered,
      samples: learnedSamples.map((s) => ({ ...s })),
      gateThreshold: active ? (personalGateThreshold || 0.62) : null,
      candidateThreshold: 0.10,
      minPositives: 3, minScenarios: 2,
      minIntra: 0.60,
      intraMin: active ? (personalIntraMin || 0.76) : (inconsistent ? 0.512 : null),
      intraMedian: active ? (personalIntraMedian || 0.84) : (inconsistent ? 0.534 : null),
      negativeMax: active && negativeCount > 0 ? (personalNegativeMax || 0.44) : null,
      autoCollect: personalAutoCollect,
      updatedAt: personalUpdatedAt,
    };
  }
  function validateMockPhrases(rawValues) {
    const src = rawValues && typeof rawValues === 'object' ? rawValues : {};
    const next = {};
    const seen = new Map();
    let total = 0;
    for (const action of MOCK_PHRASE_DEFAULT_ACTIONS) {
      if (!Array.isArray(src[action.id])) throw new Error(`「${action.label}」的短语列表格式不正确。`);
      const list = src[action.id];
      if (list.length > 24) throw new Error(`「${action.label}」最多只能添加 24 条短语。`);
      const phrases = [];
      for (const raw of list) {
        const text = String(raw == null ? '' : raw).trim();
        const len = Array.from(text).length;
        if (!len) throw new Error('短语不能为空。');
        if (len > 24) throw new Error('每条短语最多 24 个字。');
        const key = mockPhraseKey(text);
        if (!key) throw new Error('短语里至少要有可识别的文字。');
        const prev = seen.get(key);
        if (prev) {
          if (prev.actionId === action.id) throw new Error(`「${action.label}」里有重复的短语：${text}`);
          throw new Error(`短语「${text}」同时出现在「${prev.label}」和「${action.label}」里，请只保留一个。`);
        }
        if (total + phrases.length >= 60) throw new Error('全部动作合计最多添加 60 条短语，请先删减一些。');
        seen.set(key, { actionId: action.id, label: action.label });
        phrases.push(text);
      }
      next[action.id] = phrases;
      total += phrases.length;
    }
    return next;
  }
  function matchMockPhrase(text) {
    const key = mockPhraseMatchKey(text);
    if (!key) return null;
    const view = phraseView();
    for (const action of view.actions) {
      if (action.phrases.some((phrase) => mockPhraseMatchKey(phrase) === key)) return action;
    }
    return null;
  }
  const normalizeMockTts = (raw) => {
    const d = raw && typeof raw === 'object' ? raw : {};
    const mode = d.mode;
    if (!MOCK_TTS_MODES.some((m) => m.id === mode)) throw new Error('朗读驱动只能是自动、仅在线神经或本机语音。');
    const edgeVoice = typeof d.edgeVoice === 'string' ? d.edgeVoice : '';
    const localVoice = typeof d.localVoice === 'string' ? d.localVoice : '';
    if (mode !== 'local' && !MOCK_EDGE_VOICES.some((v) => v.id === edgeVoice)) {
      throw new Error('所选在线音色不可用，请换一个音色再试。');
    }
    if (mode === 'local' && !MOCK_LOCAL_VOICES.some((v) => v.id === localVoice)) {
      throw new Error('所选本机语音未安装，请换一个本机语音或改用在线音色。');
    }
    const rate = Number(d.rate);
    if (!Number.isFinite(rate) || rate < 0.70 || rate > 1.30) throw new Error('语速需要在 0.7× 到 1.3× 之间。');
    const pitchHz = Number(d.pitchHz);
    if (!Number.isFinite(pitchHz) || pitchHz < -20 || pitchHz > 20) throw new Error('音调需要在 -20Hz 到 20Hz 之间。');
    const volume = Number(d.volume);
    if (!Number.isFinite(volume) || volume < 0.5 || volume > 1.5) throw new Error('朗读音量需要在 0.5× 到 1.5× 之间。');
    return {
      mode,
      edgeVoice: edgeVoice || MOCK_TTS_DEFAULT.edgeVoice,
      localVoice: localVoice || MOCK_TTS_DEFAULT.localVoice,
      rate: Math.round(rate * 100) / 100, pitchHz: Math.round(pitchHz), volume: Math.round(volume * 100) / 100,
    };
  };

  const info = () => ({
    app: 'Siri', version: '1.0.0-mock', platform: 'win32',
    brain: true, stt: true, brainState: 'ready', sttState: 'ready',
    expanded, launching: false, hotkeys: [],
    config: { autoSpeak, voiceName: 'zh-CN-XiaoxiaoNeural' },
  });
  const motionEntry = () => MOTION_PRESETS.find((p) => p.key === motionPresetKey) || MOTION_PRESETS[2];
  const motionView = () => {
    const active = motionEntry();
    return { preset: active.key, scale: active.scale, defaultPreset: 'slow', presets: MOTION_PRESETS.map((p) => ({ ...p })) };
  };
  const scaledTiming = () => {
    const scale = motionEntry().scale;
    const timing = { ...MOTION_BASE_TIMING };
    for (const key of MOTION_TIMING_KEYS) timing[key] = Math.max(1, Math.round(timing[key] * scale));
    return timing;
  };

  const api = {
    platform: 'mock',
    onEvent(fn) {
      if (typeof fn !== 'function') return () => {};
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    async getBootstrap() {
      return {
        version: '1.0.0-mock',
        info: info(),
        launch: false,
        expanded,
        anchor: { x: 1160, y: 120 },
        config: { autoSpeak, voiceName: 'zh-CN-XiaoxiaoNeural', motion: motionView(), timing: scaledTiming() },
        timing: scaledTiming(),
        screen: { width: 1280, height: 720, scaleFactor: 1, workArea: { x: 0, y: 0, width: 1280, height: 720 } },
        sessionId: null,
        launchCount: 1,
        paths: {},
      };
    },
    send(type, payload) { this.call(type, payload).catch((error) => console.warn('[mock] send failed', type, error?.message)); },
    async call(type, payload = {}) {
      payload = payload || {};
      if (failNextMap.has(type)) {
        const message = failNextMap.get(type);
        failNextMap.delete(type);
        await delay(15);
        throw new Error(message);
      }
      switch (type) {
        case 'getSettings':
          await delay(settingsDelay);
          {
            const settings = { version: '2.6.0-mock', wake: wakeView(), tts: ttsView(), phrases: phraseView(), defaults: { tts: { ...MOCK_TTS_DEFAULT } } };
            if (!voiceHistoryMissing) settings.voiceHistory = voiceHistoryView();
            return settings;
          }
        case 'setVoiceHistoryEnabled': {
          if (typeof payload.enabled !== 'boolean') throw new Error('语音历史开关只能是开或关。');
          await delay(historyDelay);
          voiceHistory.enabled = payload.enabled;
          return { ok: true, voiceHistory: voiceHistoryView() };
        }
        case 'clearVoiceHistory': {
          await delay(historyDelay);
          voiceHistory.interactions = 0;
          voiceHistory.learning = 0;
          voiceHistory.bytes = 0;
          return { ok: true, voiceHistory: voiceHistoryView() };
        }
        case 'openVoiceHistoryFolder': {
          await delay(historyDelay);
          return { ok: true, dir: voiceHistory.dir };
        }
        case 'setPhraseActions': {
          const rawValues = payload && payload.values && typeof payload.values === 'object' ? payload.values : payload;
          const next = validateMockPhrases(rawValues);
          await delay(phraseDelay);
          phraseValues = next;
          return { ok: true, phrases: phraseView() };
        }
        case 'kwsLearnSample': {
          const kind = payload.kind === 'negative' ? 'negative' : (payload.kind === 'positive' ? 'positive' : '');
          if (!kind) throw new Error('样本类型只能是正例或反例。');
          const scenario = kind === 'negative' ? 'negative' : String(payload.scenario || '');
          const scenarioMeta = kind === 'negative' ? null : MOCK_LEARN_SCENARIOS.find((s) => s.id === scenario);
          if (kind === 'positive' && !scenarioMeta) throw new Error('未知的学习场景。');
          const bytes = mockPcmBytes(payload.pcm);
          if (!bytes) throw new Error('没有收到录音，请再试一次。');
          if (Number(payload.sampleRate) !== 16000) throw new Error('录音需要使用 16000Hz 采样率。');
          const durationMs = Math.round(bytes / 32);
          if (durationMs < 450) throw new Error(kind === 'negative' ? '录音太短了，再说一句普通的话试试。' : '录音太短了，再叫一声「Siri」试试。');
          if (durationMs > 6000) throw new Error('这一句太长了，叫一声「Siri」就好的。');
          const before = personalView();
          await delay(learnDelay);
          const label = kind === 'negative' ? '不是叫它的话' : scenarioMeta.label;
          const sample = {
            id: 'mock-learn-' + (++learnSeq), kind, scenario,
            scenarioLabel: label, createdAt: new Date().toISOString(), ms: durationMs,
            frames: Math.max(1, Math.round(durationMs / 10)), source: kind === 'negative' ? 'negative' : 'scene',
          };
          learnedSamples.push(sample);
          personalUpdatedAt = sample.createdAt;
          const personal = personalView();
          let message;
          if (kind === 'negative') message = `已记下这条反例（共 ${personal.negatives} 句），帮 Siri 分辨什么时候不是你在叫它。`;
          else if (personal.active && !before.active) message = `已学会你的叫法：${personal.positives} 句样本，覆盖 ${personal.coveredCount} 种情况。之后会按你的叫法守听；还可以继续录更多情况。`;
          else if (personal.active) message = `已记住这句「${label}」。现在有 ${personal.positives} 句样本、覆盖 ${personal.coveredCount} 种情况——可以继续录，样本越多越懂你。`;
          else if (personal.quality === 'inconsistent') message = `已记住这句「${label}」。现在有 ${personal.positives} 句样本、覆盖 ${personal.coveredCount} 种情况，但这些叫法彼此差异有点大，暂时仍用通用唤醒；可以清空已学的声音后按情景卡重录。`;
          else message = `已记住这句「${label}」。已学 ${personal.positives}/${personal.minPositives} 句，覆盖 ${personal.coveredCount}/${personal.minScenarios} 种情况。`;
          return { ok: true, applied: true, sample: { ...sample }, personal, message };
        }
        case 'kwsSetPersonalOptions': {
          if (typeof payload.autoCollect !== 'boolean') throw new Error('日常继续学习选项格式不正确。');
          await delay(80);
          personalAutoCollect = payload.autoCollect;
          return { ok: true, personal: personalView() };
        }
        case 'kwsResetPersonal': {
          await delay(120);
          learnedSamples = [];
          personalGateThreshold = null;
          personalIntraMin = null;
          personalIntraMedian = null;
          personalNegativeMax = null;
          personalInconsistent = false;
          personalUpdatedAt = new Date().toISOString();
          return { ok: true, applied: true, wake: wakeView() };
        }
        case 'setTtsSettings': {
          const next = normalizeMockTts(payload);
          await delay(45);
          ttsSettings = next;
          // Mirrors main: save persists first, then emits config.tts asynchronously.
          later(() => emit({ kind: 'config', config: { tts: ttsView() } }), 8);
          return { ok: true, tts: ttsView() };
        }
        case 'ttsPreview': {
          const next = normalizeMockTts(payload.settings || ttsSettings);
          await delay(previewDelay);
          const local = next.mode === 'local';
          const voice = local ? next.localVoice : next.edgeVoice;
          const audio = buildMockPreviewWav({ durationSec: 1.05, baseHz: local ? 245 : 330 });
          return {
            id: 'mock-preview-' + (++previewSeq), audio, format: 'wav',
            engine: local ? 'mock-sapi' : 'mock-edge-neural', voice,
          };
        }
        case 'kwsCalibrate': {
          const posBytes = mockPcmBytes(payload.positivePcm);
          const negBytes = mockPcmBytes(payload.negativePcm);
          if (!posBytes) throw new Error('没有收到「Siri」校准录音，请再读一次。');
          if (!negBytes) throw new Error('没有收到普通句子的校准录音，请再读一次。');
          if (Number(payload.sampleRate) !== 16000) throw new Error('校准录音需要使用 16000Hz 采样率。');
          if (posBytes < 1600) throw new Error('「Siri」的录音太短了，请再读一次。');
          if (negBytes < 1600) throw new Error('普通句子的录音太短了，请再读一次。');
          await delay(calibrateDelay);
          const round = wakeProfile.rounds + 1;
          const usePrefix = round >= 2;
          const selectedVariant = usePrefix ? 'prefix_sir' : 'base';
          const variant = MOCK_WAKE_VARIANTS.find((v) => v.id === selectedVariant);
          const threshold = usePrefix ? 0.12 : 0.15;
          const stats = usePrefix
            ? { positivesDetected: 5, positivesTotal: 5, negativesFalse: 0, negativesTotal: 2, reward: 10, avgLatencyMs: 58 }
            : { positivesDetected: 4, positivesTotal: 5, negativesFalse: 0, negativesTotal: 2, reward: 8, avgLatencyMs: 62 };
          const updatedAt = new Date().toISOString();
          wakeProfile = {
            threshold, variantSet: selectedVariant, variantLabel: variant.label, keywordsCount: variant.keywordsCount,
            updatedAt, rounds: round, stats,
          };
          wakeHistory = [{ round, threshold, variantSet: selectedVariant, variantLabel: variant.label, updatedAt, stats: { ...stats } }, ...wakeHistory].slice(0, 5);
          const candidates = [];
          for (const variantSet of (usePrefix ? ['base', 'prefix_sir'] : ['base'])) {
            for (const candidateThreshold of [0.10, 0.12, 0.15, 0.18, 0.20]) {
              const selected = variantSet === selectedVariant && candidateThreshold === threshold;
              const covered = selected ? stats.positivesDetected : (candidateThreshold <= 0.12 ? 5 : candidateThreshold <= 0.15 ? 4 : candidateThreshold <= 0.18 ? 3 : 2);
              candidates.push({
                variantSet, threshold: candidateThreshold, coveredPositives: covered, positivesTotal: 5,
                falseAlarms: 0, extraHits: 0, reward: selected ? stats.reward : Math.max(0, covered * 2 - 2),
                avgLatencyMs: stats.avgLatencyMs + (selected ? 0 : 4), selected,
              });
            }
          }
          const best = candidates.find((c) => c.selected);
          const message = usePrefix
            ? `校准完成：命中 ${stats.positivesDetected}/${stats.positivesTotal}，误唤醒 0；已应用阈值 ${threshold}（第 ${round} 轮 · sir 前缀）`
            : `校准完成：命中 ${stats.positivesDetected}/${stats.positivesTotal}，误唤醒 0；已应用阈值 ${threshold}（第 ${round} 轮）`;
          const evaluation = {
            positives: { segments: Array.from({ length: 5 }, (_, i) => ({ startMs: 400 + i * 2050, endMs: 1900 + i * 2050, activeMs: 1250, rms: 0.12, peak: 0.34 })) },
            negatives: { segments: [{ startMs: 300, endMs: 2400, activeMs: 1700, rms: 0.1, peak: 0.27 }, { startMs: 2900, endMs: 5200, activeMs: 1900, rms: 0.11, peak: 0.3 }] },
            candidates, best, testedVariantSets: usePrefix ? ['base', 'prefix_sir'] : ['base'], analyzedMs: calibrateDelay,
          };
          return { ok: true, applied: true, profile: { ...wakeProfile, stats: { ...stats } }, message, evaluation };
        }
        case 'bootstrap':
          return api.getBootstrap();
        case 'rendererReady': {
          later(() => emit({ kind: 'ready', info: info() }), 30);
          return { ok: true };
        }
        case 'expand': {
          hidden = false;
          if (!expanded) {
            expanded = true;
            later(() => emit({ kind: 'expand', reason: payload.reason || 'mock' }), 16);
            later(() => emit({ kind: 'pointer', x: -999, y: -999, inside: false, overOrb: false }), 18);
          }
          return { expanded: true };
        }
        case 'hideOrb': {
          const force = !!payload.force;
          if (expanded && !force) return { ok: false, reason: 'expanded' };
          if (expanded) expanded = false;
          if (!hidden) {
            hidden = true;
            // Real main emits hidden after its fade; mock keeps the same event contract
            // but skips the event if the orb was already recalled meanwhile.
            later(() => { if (hidden) emit({ kind: 'hidden', reason: payload.reason || 'mock', forced: force }); }, force ? 140 : 900);
          }
          return { ok: true };
        }
        case 'collapse': {
          if (!expanded) return { expanded: false };
          expanded = false;
          emit({ kind: 'stopSpeech', reason: 'collapse' });
          later(() => emit({ kind: 'ready', info: info() }), 380);
          return { expanded: false };
        }
        case 'toggle': {
          if (expanded) {
            expanded = false;
            emit({ kind: 'collapse', reason: 'toggle' });
            emit({ kind: 'stopSpeech', reason: 'collapse' });
            later(() => emit({ kind: 'ready', info: info() }), 380);
          } else {
            expanded = true;
            later(() => emit({ kind: 'expand', reason: 'toggle' }), 16);
          }
          return { ok: true, expanded };
        }
        case 'ask': {
          const text = String(payload.text || '').trim();
          if (!text) throw new Error('说点什么吧，我在听。');
          const id = 'mock-' + (++seq);
          if (activeAsk) clearTimers();
          activeAsk = id;
          const phrase = matchMockPhrase(text);
          if (phrase) {
            later(() => { if (activeAsk === id) emit({ kind: 'status', id, state: 'thinking', detail: null }); }, 60);
            later(() => {
              if (activeAsk !== id) return;
              emit({ kind: 'status', id, state: 'answering', detail: null });
              emit({
                kind: 'answer', id, text: phrase.reply, sessionId: 'mock-session', ms: 260, local: true,
                action: phrase.id, actionId: phrase.id, skillId: 'phrases',
              });
              activeAsk = null;
              later(() => emit({ kind: 'status', state: 'done' }), 1800);
            }, 300);
            return { id };
          }
          const reply = cannedReply(text);
          later(() => { if (activeAsk === id) emit({ kind: 'status', id, state: 'thinking', detail: null }); }, 90);
          const think = 1050 + Math.min(650, text.length * 26);
          later(() => {
            if (activeAsk !== id) return;
            emit({ kind: 'status', id, state: 'answering', detail: null });
            emit({ kind: 'answer', id, text: reply, sessionId: 'mock-session', ms: think, local: false });
            activeAsk = null;
            later(() => emit({ kind: 'status', state: 'done' }), 2200);
          }, think);
          return { id };
        }
        case 'cancel': {
          if (activeAsk) { const id = activeAsk; activeAsk = null; emit({ kind: 'cancelled', id }); }
          return { ok: true };
        }
        case 'retryBrain':
          later(() => { emit({ kind: 'brainReady', info: info() }); emit({ kind: 'status', state: 'ready', detail: 'DSH · 在线' }); }, 350);
          return { ok: true };
        case 'speak': {
          const text = String(payload.text || '').trim();
          if (!text) throw new Error('没有可以朗读的内容。');
          if (!autoSpeak && !payload.force) return { skipped: true, reason: 'autoSpeak-off' };
          // Mock 不产生真实音频：由 renderer 用合成人声包络演示「说话」。
          return { skipped: true, reason: 'mock-simulated' };
        }
        case 'stopSpeech': {
          emit({ kind: 'stopSpeech', reason: payload.reason || 'mock' });
          return { ok: true };
        }
        case 'setAutoSpeak': {
          autoSpeak = !!payload.enabled;
          emit({ kind: 'config', config: { autoSpeak, voiceName: 'zh-CN-XiaoxiaoNeural' } });
          if (!autoSpeak) emit({ kind: 'stopSpeech', reason: 'muted' });
          return { autoSpeak };
        }
        case 'setMotionPreset': {
          const wanted = String(payload.preset || '');
          const entry = MOTION_PRESETS.find((p) => p.key === wanted);
          if (!entry) throw new Error('未知的动画速率选项。');
          motionPresetKey = entry.key;
          later(() => emit({
            kind: 'config',
            config: { autoSpeak, voiceName: 'zh-CN-XiaoxiaoNeural', motion: motionView(), timing: scaledTiming() },
          }), 12);
          return { ok: true, motion: motionView() };
        }
        case 'transcribe': {
          lastTranscribePayload = payload && typeof payload === 'object' ? { ...payload } : payload;
          await delay(560);
          const entry = MOCK_TRANSCRIPTS[nextTranscript % MOCK_TRANSCRIPTS.length];
          const text = typeof entry === 'string' ? entry : String((entry && entry.text) || '');
          const meta = entry && typeof entry === 'object' && entry.meta && typeof entry.meta === 'object' ? entry.meta : {};
          nextTranscript += 1;
          return { text, ms: 560, mock: true, ...meta };
        }
        case 'newSession': {
          clearTimers();
          activeAsk = null;
          return { ok: true };
        }
        case 'setHitRegions': {
          api.__hitRegions = payload?.regions || [];
          return { ok: true };
        }
        case 'dragStart':
          emit({ kind: 'drag', active: true });
          return { ok: true };
        case 'dragEnd':
          emit({ kind: 'drag', active: false, anchor: { x: 1160, y: 120 } });
          return { ok: true };
        case 'getStatus':
          return info();
        case 'relaunch':
          emit({ kind: 'collapse', reason: 'relaunch' });
          emit({ kind: 'relaunch' });
          return { ok: true };
        default:
          return {};
      }
    },
  };

  // 测试 / 截图辅助（仅 mock 存在）
  api.__mock = {
    emit,
    info,
    get expanded() { return expanded; },
    get hidden() { return hidden; },
    setExpanded(value) { expanded = !!value; if (expanded) hidden = false; },
    setAutoSpeak(value) { autoSpeak = !!value; },
    setMotionPreset(value) { if (MOTION_PRESETS.some((p) => p.key === value)) motionPresetKey = value; },
    get motionPreset() { return motionPresetKey; },
    setNextTranscript(text, meta = null) {
      MOCK_TRANSCRIPTS[nextTranscript % MOCK_TRANSCRIPTS.length] = meta && typeof meta === 'object'
        ? { text: String(text), meta: { ...meta } }
        : String(text);
    },
    getLastTranscribePayload() { return lastTranscribePayload ? { ...lastTranscribePayload } : null; },
    interruptAsk() {
      clearTimers();
      activeAsk = null;
    },
    emitError(id, message, code = 'mock-error') {
      clearTimers();
      activeAsk = null;
      emit({ kind: 'error', id: id || 'mock-error', message: String(message || '刚才的风有点大，我没接住这句话。'), code });
    },
    async injectAnswer(text, id = 'mock-inj-' + (++seq)) {
      emit({ kind: 'status', id, state: 'answering', detail: null });
      emit({ kind: 'answer', id, text: String(text), sessionId: 'mock-session', ms: 920, local: false });
      activeAsk = null;
      later(() => emit({ kind: 'status', state: 'done' }), 2200);
      return id;
    },
    async injectStatus(state, detail = null, id = null) {
      emit({ kind: 'status', id, state, detail });
    },
    failNext(type, message = '模拟失败，请稍后再试。') {
      failNextMap.set(String(type), String(message || '模拟失败，请稍后再试。'));
    },
    setSettingsDelay(ms) { settingsDelay = Math.max(0, Number(ms) || 0); },
    setCalibrateDelay(ms) { calibrateDelay = Math.max(0, Number(ms) || 0); },
    setPreviewDelay(ms) { previewDelay = Math.max(0, Number(ms) || 0); },
    setLearnDelay(ms) { learnDelay = Math.max(0, Number(ms) || 0); },
    setPhraseDelay(ms) { phraseDelay = Math.max(0, Number(ms) || 0); },
    setHistoryDelay(ms) { historyDelay = Math.max(0, Number(ms) || 0); },
    getTtsSettings() { return { ...ttsSettings }; },
    getWakeProfile() { return { ...wakeProfile, stats: wakeProfile.stats ? { ...wakeProfile.stats } : null }; },
    getPhrases() { return phraseView(); },
    getPersonal() { return personalView(); },
    getVoiceHistory() { return voiceHistoryView(); },
    setVoiceHistory(patch = {}) {
      if (patch && typeof patch === 'object') {
        if (typeof patch.enabled === 'boolean') voiceHistory.enabled = patch.enabled;
        if (typeof patch.dir === 'string') voiceHistory.dir = patch.dir;
        for (const key of ['interactions', 'learning', 'bytes']) {
          if (Number.isFinite(Number(patch[key]))) voiceHistory[key] = Math.max(0, Math.floor(Number(patch[key])));
        }
      }
      return voiceHistoryView();
    },
    setVoiceHistoryMissing(on) { voiceHistoryMissing = !!on; },
    setPersonalInconsistent(on) { personalInconsistent = !!on; },
    closing() { closed = true; clearTimers(); },
  };

  return api;
}

  window.SiriMock = { createMockBridge };
})();
