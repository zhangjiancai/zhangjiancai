// Siri 2.5 · Settings UI (classic script, no build step).
// One overlay inside the veil, rendered from ordered section components so future
// settings can be added with registerSection()/new cards without rewriting the shell.
// Sections: 学我的叫法 (personal wake learning across scenarios + negatives + autoCollect)
// + 朗读驱动 (TTS mode/voice/rate/pitch/volume, preview/save/defaults)
// + 短语动作 (hide/openSettings/newConversation phrase drafts, save/restore defaults).
// All backend access goes through the injected bridge contract.
(() => {
  'use strict'

  const DEFAULT_PREVIEW_TEXT = '你好，我是 Siri。这是现在的朗读声音。'
  const FALLBACK_MODES = Object.freeze([
    { id: 'auto', label: '自动', hint: '在线神经音色优先；失败时回退本机语音' },
    { id: 'edge', label: '仅在线神经', hint: '只用在线神经音色；失败不朗读，不会降级成机器人声' },
    { id: 'local', label: '本机语音', hint: '离线可用；音色取决于 Windows 已安装语音' },
  ])
  const FALLBACK_EDGE_VOICES = Object.freeze([
    { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 温暖自然', locale: 'zh-CN', gender: '女', hint: '在线神经音色' },
    { id: 'zh-CN-XiaoyiNeural', label: '晓伊 · 活泼清亮', locale: 'zh-CN', gender: '女' },
    { id: 'zh-CN-YunjianNeural', label: '云健 · 沉稳有力', locale: 'zh-CN', gender: '男' },
    { id: 'zh-CN-YunxiNeural', label: '云希 · 清朗少年', locale: 'zh-CN', gender: '男' },
    { id: 'zh-CN-YunyangNeural', label: '云扬 · 专业播音', locale: 'zh-CN', gender: '男' },
    { id: 'zh-CN-YunxiaNeural', label: '云夏 · 天真童声', locale: 'zh-CN', gender: '男' },
    { id: 'zh-CN-liaoning-XiaobeiNeural', label: '晓北 · 东北口音', locale: 'zh-CN', gender: '女' },
    { id: 'zh-CN-shaanxi-XiaoniNeural', label: '晓妮 · 陕西口音', locale: 'zh-CN', gender: '女' },
    { id: 'zh-TW-HsiaoChenNeural', label: '晓臻 · 台湾女声', locale: 'zh-TW', gender: '女' },
  ])
  const FALLBACK_LOCAL_VOICES = Object.freeze([
    { id: 'Microsoft Huihui Desktop', label: '慧慧 · 本机', locale: 'zh-CN', gender: '女', hint: 'Windows 本机语音' },
  ])
  const FALLBACK_TTS = Object.freeze({ mode: 'auto', edgeVoice: 'zh-CN-XiaoxiaoNeural', localVoice: 'Microsoft Huihui Desktop', rate: 0.93, pitchHz: 0, volume: 1.0 })
  const WAKE_FALLBACK = Object.freeze({
    engine: 'sherpa-onnx-kws', model: 'sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20',
    threshold: 0.15, effectiveThreshold: 0.15, variantSet: 'base', variantLabel: '标准 18 个发音', keywordsCount: 18,
    updatedAt: null, rounds: 0, stats: null, defaultThreshold: 0.15, ready: false, state: 'unknown',
    variantSets: [{ id: 'base', label: '标准 18 个发音' }, { id: 'prefix_sir', label: '18 个发音 + sir 前缀' }],
  })
  const FALLBACK_SCENARIOS = Object.freeze([
    { id: 'normal', label: '平常叫一声', hint: '安静时，用平时说话的音量叫一声「Siri」。' },
    { id: 'soft', label: '小声叫', hint: '压低声音，像夜里轻轻叫它一声。' },
    { id: 'far', label: '隔远一点', hint: '离开电脑一两步，或转头朝远处叫「Siri」。' },
    { id: 'fast', label: '着急时叫', hint: '语速快一点、连着叫一声「Siri」。' },
    { id: 'slow', label: '慢一点叫', hint: '放松、拖长一点地叫「Siri」。' },
    { id: 'tired', label: '刚睡醒叫', hint: '用慵懒、含糊一点的声音叫「Siri」。' },
    { id: 'bright', label: '提高音调', hint: '开心一点、提高音调叫一声「Siri」。' },
    { id: 'noisy', label: '有背景声时叫', hint: '开着音乐或电视（或旁边有人说话）时，再叫「Siri」。' },
    { id: 'walking', label: '走动着叫', hint: '边走边叫，或身体晃动时叫「Siri」。' },
  ])
  const FALLBACK_PERSONAL = Object.freeze({
    active: false, quality: 'insufficient', positives: 0, negatives: 0, coveredCount: 0, scenariosCovered: [], samples: [],
    gateThreshold: null, candidateThreshold: 0.10, minPositives: 3, minScenarios: 2,
    minIntra: 0.60, intraMin: null, intraMedian: null, negativeMax: null, autoCollect: true, updatedAt: null,
  })
  const FALLBACK_VOICE_HISTORY = Object.freeze({
    enabled: true, dir: '', interactions: 0, learning: 0, entries: 0, bytes: 0,
    maxInteractions: 200, maxLearning: 100,
  })
  const FALLBACK_PHRASE_ACTIONS = Object.freeze([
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
  ])
  const TTS_SCALAR_KEYS = ['mode', 'edgeVoice', 'localVoice', 'rate', 'pitchHz', 'volume']
  const PHRASE_ACTION_IDS = ['hide', 'openSettings', 'newConversation']
  const LEARN_RECORD_MAX_MS = 3500
  const LEARN_MIN_RECORDING_MS = 600
  const MAX_PHRASES_PER_ACTION = 24
  const MAX_PHRASE_CHARS = 24

  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
  const roundTo = (v, digits = 2) => Math.round(Number(v) * 10 ** digits) / 10 ** digits
  const ptr = (value) => (value && typeof value.then === 'function' ? value : Promise.resolve(value))

  function escapeHtml(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
  }

  function cleanError(error, fallback = '刚才出了点小状况，请再试一次。') {
    let message = String((error && error.message) || error || fallback)
    message = message.replace(/^Error invoking remote method '[^']+':\s*/i, '').replace(/^(Uncaught\s*)?Error:\s*/i, '')
    return message.trim() || fallback
  }

  function formatDateTime(iso) {
    if (!iso) return ''
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return String(iso)
    const pad = (n) => String(n).padStart(2, '0')
    return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`
  }

  function formatNumber(value, digits = 2) {
    const n = Number(value)
    return Number.isFinite(n) ? n.toFixed(digits) : '—'
  }

  function formatReward(value) {
    const n = Number(value)
    if (!Number.isFinite(n)) return '—'
    return `${n >= 0 ? '+' : ''}${n.toFixed(2)}`
  }

  function formatHistoryBytes(bytes) {
    const n = Math.max(0, Number(bytes) || 0)
    if (n === 0) return '0 MB'
    const mb = n / (1024 * 1024)
    if (mb < 0.01) return '< 0.01 MB'
    return `${mb >= 10 ? mb.toFixed(1) : mb.toFixed(2)} MB`
  }

  function oneLine(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
  }

  function phraseKey(value) {
    // Same compact key the backend uses for duplicate detection: lowercase and
    // strip whitespace/punctuation/symbols only. (Matching separately tolerates
    // a trailing modal particle; that must not turn two distinct stored phrases
    // into a false duplicate hint here.)
    return String(value == null ? '' : value).normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
  }

  function clonePhraseValues(phrases) {
    const result = {}
    for (const action of (phrases && Array.isArray(phrases.actions) ? phrases.actions : [])) {
      result[action.id] = Array.isArray(action.phrases) ? action.phrases.slice() : []
    }
    return result
  }

  class SettingsUI {
    /**
     * @param {object} options
     * @param {object} options.bridge window.siri-compatible bridge
     * @param {object} options.voice VoiceIO instance (playAudio/stopSpeech)
     * @param {boolean} [options.mock] preview/mock mode (never touches a real microphone)
     * @param {object} [options.hooks] { onRequestClose, onSavedTts, onSettingsLoaded, onProfileApplied,
     *   onCalibrationActiveChange, stopNarration, toast, announce }
     */
    constructor({ bridge, voice, mock = false, hooks = {} } = {}) {
      this.bridge = bridge
      this.voice = voice
      this.mock = !!mock
      this.hooks = hooks || {}
      this.layer = document.getElementById('settings-layer')
      this.panel = document.getElementById('settings-panel')
      this.body = document.getElementById('settings-body')
      this.titleEl = document.getElementById('settings-title')
      this.closeBtn = document.getElementById('settings-close')
      this.sections = new Map()
      this._loadSeq = 0
      this._previewSeq = 0
      this._learnSeq = 0
      this._historySeq = 0
      this._focusTimer = 0
      this.isOpen = false
      this.view = 'idle'
      this.loading = false
      this.loadError = ''
      this.settings = null
      this.savedTts = null
      this.draft = null
      this.defaults = null
      this.ttsSaving = false
      this.ttsFeedback = null
      this.previewLoading = false
      this.previewActive = false
      this.previewAudioStarting = false
      this.previewError = ''
      this.learnBusy = false
      this.learning = this._newLearning()
      this.savedPhrases = null
      this.phrasesDraft = null
      this.phrasesFeedback = null
      this.phrasesSaving = false
      this.phraseInputs = {}
      this.phraseErrors = {}
      this.leaveGuard = false
      this.leaveGuardEl = null
      this.history = this._newHistoryState()
      this.registerSection({ id: 'wake', title: '让 Siri 学我的叫法', order: 10, render: () => this.renderWakeSection() })
      this.registerSection({ id: 'tts', title: '朗读驱动', order: 20, render: () => this.renderTtsSection() })
      this.registerSection({ id: 'phrases', title: '短语动作', order: 30, render: () => this.renderPhrasesSection() })
      this.registerSection({ id: 'voiceHistory', title: '语音历史', order: 40, render: () => this.renderVoiceHistorySection() })
      this._bind()
    }

    _newLearning() {
      return {
        phase: 'idle', kind: null, scenario: null, recorder: null, stopping: false,
        error: '', message: '', messageType: '', lastProgress: null,
        optionsBusy: false, optionsMessage: '', optionsError: '', resetConfirm: false, resetBusy: false,
      }
    }

    _newHistoryState() {
      return { saving: false, clearing: false, opening: false, error: '', message: '', messageType: '', clearConfirm: false }
    }

    /** Register an ordered settings section. render() returns HTML bound through data-settings-action. */
    registerSection(section) {
      if (!section || !section.id || typeof section.render !== 'function') return
      this.sections.set(String(section.id), { title: '', order: 100, ...section })
    }

    _bind() {
      if (this.closeBtn) this.closeBtn.addEventListener('click', () => this._requestClose())
      if (this.layer) {
        this.layer.addEventListener('pointerdown', (event) => {
          if (event.target === this.layer) this._requestClose()
        })
      }
      if (this.panel) {
        this.panel.addEventListener('keydown', (event) => this._onPanelKeydown(event))
      }
      if (this.body) {
        this.body.addEventListener('click', (event) => this._onBodyClick(event))
        this.body.addEventListener('input', (event) => this._onBodyInput(event))
        this.body.addEventListener('change', (event) => this._onBodyChange(event))
        this.body.addEventListener('keydown', (event) => this._onBodyKeydown(event))
      }
    }

    _requestClose() {
      this.requestClose()
    }

    hasUnsavedChanges() {
      return !!(this.isTtsDirty() || this.isPhrasesDirty())
    }

    /** ×/backdrop/Esc funnel through here. Unsaved drafts get an inline keep/discard bar. */
    requestClose({ force = false } = {}) {
      if (!this.isOpen) return
      if (!force && !this.learnBusy && this.hasUnsavedChanges()) {
        this._showLeaveGuard()
        return
      }
      this._hideLeaveGuard()
      if (typeof this.hooks.onRequestClose === 'function') this.hooks.onRequestClose()
    }

    _showLeaveGuard() {
      if (!this.panel) { this.hooks.onRequestClose?.(); return }
      this._hideLeaveGuard()
      const el = document.createElement('div')
      el.className = 'settings-leave-guard'
      el.id = 'settings-leave-guard'
      el.setAttribute('role', 'alert')
      el.innerHTML = [
        '<p class="settings-leave-guard__text"><strong>有修改还没保存</strong><span>现在关闭会丢掉刚才的修改。</span></p>',
        '<div class="settings-leave-guard__actions">',
        '  <button type="button" class="settings-btn settings-btn--ghost settings-btn--small" id="btn-leave-keep">继续编辑</button>',
        '  <button type="button" class="settings-btn settings-btn--primary settings-btn--small" id="btn-leave-discard">放弃修改并关闭</button>',
        '</div>',
      ].join('')
      el.addEventListener('click', (event) => {
        const btn = event.target && event.target.closest ? event.target.closest('button') : null
        if (!btn) return
        if (btn.id === 'btn-leave-keep') {
          this._hideLeaveGuard()
          this.focusLater('#settings-close')
        } else if (btn.id === 'btn-leave-discard') {
          this._hideLeaveGuard()
          if (typeof this.hooks.onRequestClose === 'function') this.hooks.onRequestClose()
        }
      })
      this.panel.appendChild(el)
      this.leaveGuardEl = el
      this.leaveGuard = true
      this.focusLater('#btn-leave-keep')
    }

    _hideLeaveGuard() {
      if (this.leaveGuardEl) { try { this.leaveGuardEl.remove() } catch { /* ignore */ } this.leaveGuardEl = null }
      this.leaveGuard = false
    }

    _onPanelKeydown(event) {
      if (event.key !== 'Tab' || !this.isOpen || !this.panel) return
      const focusables = [...this.panel.querySelectorAll('button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')]
        .filter((el) => !el.hidden && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden')
      if (!focusables.length) return
      const first = focusables[0]
      const last = focusables[focusables.length - 1]
      const active = document.activeElement
      if (!this.panel.contains(active)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); return }
      if (event.shiftKey && active === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus() }
    }

    // ------------------------------------------------------------------ open/load
    open() {
      if (!this.layer || !this.body) return
      this._clearTimers()
      this._loadSeq += 1
      this._previewSeq += 1
      this._learnSeq += 1
      this._historySeq += 1
      this.isOpen = true
      this.layer.inert = false
      this.layer.removeAttribute('inert')
      this.layer.setAttribute('aria-hidden', 'false')
      this.loading = true
      this.loadError = ''
      this.view = 'loading'
      this.settings = null
      this.savedTts = null
      this.draft = null
      this.defaults = null
      this.ttsSaving = false
      this.ttsFeedback = null
      this.previewLoading = false
      this.previewActive = false
      this.previewAudioStarting = false
      this.previewError = ''
      this.learnBusy = false
      this.learning = this._newLearning()
      this.savedPhrases = null
      this.phrasesDraft = null
      this.phrasesFeedback = null
      this.phrasesSaving = false
      this.phraseInputs = {}
      this.phraseErrors = {}
      this.history = this._newHistoryState()
      this._hideLeaveGuard()
      if (this.body) this.body.scrollTop = 0
      this.renderLoading()
      this.focusLater('#settings-close')
      const seq = this._loadSeq
      void this._loadSettings(seq)
    }

    async _loadSettings(seq) {
      try {
        const data = await this.bridge.call('getSettings', null)
        if (seq !== this._loadSeq || !this.isOpen) return
        this.applySettings(data)
        this.loading = false
        this.loadError = ''
        this.view = 'main'
        this.renderMain()
        try { this.hooks.onSettingsLoaded?.(this.settings) } catch { /* ignore */ }
        this.focusLater(null)
      } catch (error) {
        if (seq !== this._loadSeq || !this.isOpen) return
        this.loading = false
        this.loadError = cleanError(error, '读取设置失败，请稍后再试。')
        this.view = 'load-error'
        this.renderLoadError()
        this.focusLater('#settings-retry')
      }
    }

    retryLoad() {
      if (!this.isOpen) return
      this._loadSeq += 1
      this.loading = true
      this.loadError = ''
      this.view = 'loading'
      this.renderLoading()
      this.focusLater('#settings-close')
      void this._loadSettings(this._loadSeq)
    }

    applySettings(data) {
      const raw = data && typeof data === 'object' ? data : {}
      const rawDefaults = raw.defaults && typeof raw.defaults === 'object' ? raw.defaults : {}
      const defaultTts = this.normalizeTts(rawDefaults.tts || FALLBACK_TTS, null)
      const tts = this.normalizeTts(raw.tts || defaultTts, null)
      this.settings = {
        version: raw.version || '2.6',
        wake: this.normalizeWake(raw.wake),
        tts,
        phrases: this.normalizePhrases(raw.phrases),
        voiceHistory: this.normalizeVoiceHistory(raw.voiceHistory),
        defaults: { tts: this.extractTtsScalars(defaultTts) },
        raw,
      }
      this.savedTts = this.extractTtsScalars(tts)
      this.draft = { ...this.savedTts }
      this.defaults = { tts: this.extractTtsScalars(defaultTts) }
      this._ensureDraftVoices()
      this.savedPhrases = clonePhraseValues(this.settings.phrases)
      this.phrasesDraft = this._clonePhrases(this.settings.phrases)
      this.phrasesFeedback = null
      this.phrasesSaving = false
      this.phraseInputs = {}
      this.phraseErrors = {}
      this.learning.message = ''
      this.learning.messageType = ''
      this.learning.error = ''
      this._historySeq += 1
      this.history = this._newHistoryState()
    }

    normalizeTts(raw, base) {
      const src = raw && typeof raw === 'object' ? raw : {}
      const baseSrc = base || {}
      const rawModes = Array.isArray(src.modes) && src.modes.length ? src.modes : (Array.isArray(baseSrc.modes) && baseSrc.modes.length ? baseSrc.modes : FALLBACK_MODES)
      const modes = rawModes.filter(Boolean).map((mode) => {
        const id = String(mode.id || '')
        const fallback = FALLBACK_MODES.find((m) => m.id === id) || { id, label: id || '模式', hint: '' }
        return { id, label: oneLine(mode.label || fallback.label), hint: oneLine(mode.hint == null ? fallback.hint : mode.hint) }
      }).filter((mode) => mode.id)
      const modeList = modes.length ? modes : FALLBACK_MODES.map((mode) => ({ ...mode }))

      const hasVoices = src.voices && typeof src.voices === 'object'
      const voiceSrc = hasVoices ? src.voices : (baseSrc.voices && typeof baseSrc.voices === 'object' ? baseSrc.voices : {})
      const normalizeVoices = (list, fallback, isExplicitEmpty) => {
        if (!Array.isArray(list)) return fallback.map((voice) => ({ ...voice }))
        return list.filter(Boolean).map((voice) => ({
          id: String(voice.id || ''),
          label: oneLine(voice.label || voice.id || ''),
          locale: oneLine(voice.locale || ''),
          gender: oneLine(voice.gender || ''),
          hint: oneLine(voice.hint || ''),
        })).filter((voice) => voice.id)
      }
      const explicitVoices = hasVoices || (baseSrc.voices && typeof baseSrc.voices === 'object')
      const voices = {
        edge: (explicitVoices && voiceSrc.edge && Array.isArray(voiceSrc.edge))
          ? normalizeVoices(voiceSrc.edge, FALLBACK_EDGE_VOICES)
          : normalizeVoices(voiceSrc.edge, FALLBACK_EDGE_VOICES),
        local: (explicitVoices && voiceSrc.local && Array.isArray(voiceSrc.local))
          ? normalizeVoices(voiceSrc.local, FALLBACK_LOCAL_VOICES)
          : normalizeVoices(voiceSrc.local, FALLBACK_LOCAL_VOICES),
      }
      // If backend explicitly supplies an empty local list, keep it empty (truthful "none installed").
      if (explicitVoices && voiceSrc.local && Array.isArray(voiceSrc.local) && voiceSrc.local.length === 0) voices.local = []
      if (explicitVoices && voiceSrc.edge && Array.isArray(voiceSrc.edge) && voiceSrc.edge.length === 0) voices.edge = []

      const fallback = { ...FALLBACK_TTS, ...this.extractTtsScalars(baseSrc) }
      const mode = modeList.some((m) => m.id === src.mode) ? src.mode : (modeList.some((m) => m.id === fallback.mode) ? fallback.mode : modeList[0].id)
      const edgeVoice = typeof src.edgeVoice === 'string' && src.edgeVoice ? src.edgeVoice : fallback.edgeVoice
      const localVoice = typeof src.localVoice === 'string' ? src.localVoice : fallback.localVoice
      const rate = clamp(Number.isFinite(Number(src.rate)) ? Number(src.rate) : fallback.rate, 0.70, 1.30)
      const pitchHz = clamp(Math.round(Number.isFinite(Number(src.pitchHz)) ? Number(src.pitchHz) : fallback.pitchHz), -20, 20)
      const volume = clamp(Number.isFinite(Number(src.volume)) ? Number(src.volume) : fallback.volume, 0.50, 1.50)
      return { mode, edgeVoice, localVoice, rate: roundTo(rate, 2), pitchHz, volume: roundTo(volume, 2), modes: modeList, voices }
    }

    normalizeWake(raw) {
      const src = raw && typeof raw === 'object' ? raw : {}
      const fallback = WAKE_FALLBACK
      const defaultThreshold = Number.isFinite(Number(src.defaultThreshold)) ? Number(src.defaultThreshold) : fallback.defaultThreshold
      const threshold = Number.isFinite(Number(src.threshold)) ? Number(src.threshold) : defaultThreshold
      const variantSets = Array.isArray(src.variantSets) && src.variantSets.length
        ? src.variantSets.filter(Boolean).map((v) => ({ id: String(v.id || ''), label: oneLine(v.label || v.id || '') })).filter((v) => v.id)
        : fallback.variantSets.map((v) => ({ ...v }))
      const stats = src.stats && typeof src.stats === 'object' ? {
        positivesDetected: Number(src.stats.positivesDetected) || 0,
        positivesTotal: Number(src.stats.positivesTotal) || 0,
        negativesFalse: Number(src.stats.negativesFalse) || 0,
        negativesTotal: Number(src.stats.negativesTotal) || 0,
        reward: Number.isFinite(Number(src.stats.reward)) ? Number(src.stats.reward) : 0,
        avgLatencyMs: Number.isFinite(Number(src.stats.avgLatencyMs)) ? Number(src.stats.avgLatencyMs) : 0,
      } : null
      return {
        engine: oneLine(src.engine || fallback.engine),
        model: oneLine(src.model || fallback.model),
        threshold,
        effectiveThreshold: Number.isFinite(Number(src.effectiveThreshold)) ? Number(src.effectiveThreshold) : threshold,
        profileThreshold: Number.isFinite(Number(src.profileThreshold)) ? Number(src.profileThreshold) : defaultThreshold,
        variantSet: oneLine(src.variantSet || fallback.variantSet),
        variantLabel: oneLine(src.variantLabel || fallback.variantLabel),
        keywordsCount: Number.isFinite(Number(src.keywordsCount)) ? Number(src.keywordsCount) : fallback.keywordsCount,
        updatedAt: src.updatedAt || null,
        rounds: Number.isFinite(Number(src.rounds)) ? Number(src.rounds) : 0,
        stats,
        defaultThreshold,
        ready: !!src.ready,
        state: oneLine(src.state || (src.ready ? 'ready' : fallback.state)),
        variantSets,
        personal: this.normalizePersonal(src.personal),
        scenarios: this.normalizeScenarios(src.scenarios),
      }
    }

    normalizeScenarios(raw) {
      const list = Array.isArray(raw) && raw.length ? raw : FALLBACK_SCENARIOS
      const seen = new Set()
      const scenarios = []
      for (const item of list) {
        if (!item || typeof item !== 'object') continue
        const id = oneLine(item.id)
        if (!id || seen.has(id)) continue
        seen.add(id)
        scenarios.push({ id, label: oneLine(item.label || id), hint: oneLine(item.hint || '') })
      }
      return scenarios.length ? scenarios : FALLBACK_SCENARIOS.map((s) => ({ ...s }))
    }

    normalizePersonal(raw) {
      const src = raw && typeof raw === 'object' ? raw : {}
      const fb = FALLBACK_PERSONAL
      const numberOr = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback)
      const nullableNumber = (value) => (value == null || !Number.isFinite(Number(value)) ? null : Number(value))
      const samples = Array.isArray(src.samples) ? src.samples.filter((s) => s && typeof s === 'object').map((s) => ({
        id: oneLine(s.id || ''), kind: s.kind === 'negative' ? 'negative' : 'positive',
        scenario: oneLine(s.scenario || ''), scenarioLabel: oneLine(s.scenarioLabel || s.scenario || ''),
        createdAt: s.createdAt || null, ms: Math.max(0, numberOr(s.ms, 0)),
        frames: Math.max(0, numberOr(s.frames, 0)),
        source: oneLine(s.source || (s.kind === 'negative' ? 'negative' : 'scene')),
      })) : []
      const scenariosCovered = Array.isArray(src.scenariosCovered) ? [...new Set(src.scenariosCovered.map((s) => oneLine(s)).filter(Boolean))] : []
      const positiveCount = Math.max(0, numberOr(src.positives, samples.filter((s) => s.kind === 'positive').length))
      const negativeCount = Math.max(0, numberOr(src.negatives, samples.filter((s) => s.kind === 'negative').length))
      const coveredCount = Math.max(0, numberOr(src.coveredCount, scenariosCovered.length))
      const minPositives = Math.max(1, numberOr(src.minPositives, fb.minPositives))
      const minScenarios = Math.max(1, numberOr(src.minScenarios, fb.minScenarios))
      const active = !!src.active
      const enough = positiveCount >= minPositives && coveredCount >= minScenarios
      const rawQuality = oneLine(src.quality)
      let quality = 'insufficient'
      if (active) quality = 'active'
      else if (rawQuality === 'inconsistent' || rawQuality === 'insufficient') quality = rawQuality
      else quality = enough ? 'inconsistent' : 'insufficient'
      return {
        active: !!src.active,
        quality,
        positives: positiveCount, negatives: negativeCount,
        coveredCount,
        scenariosCovered, samples,
        gateThreshold: nullableNumber(src.gateThreshold),
        candidateThreshold: numberOr(src.candidateThreshold, 0.10),
        minPositives,
        minScenarios,
        minIntra: numberOr(src.minIntra, fb.minIntra),
        intraMin: nullableNumber(src.intraMin), intraMedian: nullableNumber(src.intraMedian), negativeMax: nullableNumber(src.negativeMax),
        autoCollect: src.autoCollect !== false,
        updatedAt: src.updatedAt || null,
      }
    }

    normalizeVoiceHistory(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { ...FALLBACK_VOICE_HISTORY, available: false }
      }
      const src = raw
      const int = (value, fallback, min = 0) => {
        const n = Number(value)
        return Number.isFinite(n) ? Math.max(min, Math.floor(n)) : fallback
      }
      const interactions = int(src.interactions, 0)
      const learning = int(src.learning, 0)
      return {
        available: true,
        enabled: src.enabled !== false,
        dir: typeof src.dir === 'string' ? src.dir : '',
        interactions,
        learning,
        entries: int(src.entries, interactions + learning),
        bytes: int(src.bytes, 0),
        maxInteractions: int(src.maxInteractions, 200, 1),
        maxLearning: int(src.maxLearning, 100, 1),
      }
    }

    normalizePhrases(raw) {
      const src = raw && typeof raw === 'object' ? raw : {}
      const rawActions = Array.isArray(src.actions) && src.actions.length ? src.actions : null
      const byId = new Map((rawActions || []).filter((a) => a && a.id).map((a) => [String(a.id), a]))
      const valuesSrc = src.values && typeof src.values === 'object' ? src.values : {}
      const actions = []
      const seen = new Set()
      const add = (id, rawAction) => {
        if (seen.has(id)) return
        const fallback = FALLBACK_PHRASE_ACTIONS.find((a) => a.id === id)
        if (!fallback) return
        seen.add(id)
        const a = rawAction || {}
        const defaults = Array.isArray(a.defaults) ? a.defaults.map((p) => oneLine(p)).filter(Boolean) : fallback.defaults.slice()
        const explicit = Array.isArray(a.phrases) ? a.phrases : (Array.isArray(valuesSrc[id]) ? valuesSrc[id] : null)
        const phrases = (explicit || defaults).map((p) => oneLine(p)).filter(Boolean)
        actions.push({
          id,
          label: oneLine(a.label || fallback.label),
          description: oneLine(a.description || fallback.description),
          reply: oneLine(a.reply || fallback.reply),
          defaults,
          phrases,
        })
      }
      for (const id of PHRASE_ACTION_IDS) add(id, byId.get(id) || (rawActions ? null : undefined))
      return { values: Object.fromEntries(actions.map((a) => [a.id, a.phrases.slice()])), actions }
    }

    _clonePhrases(phrases) {
      return {
        values: clonePhraseValues(phrases),
        actions: phrases.actions.map((a) => ({ ...a, defaults: a.defaults.slice(), phrases: a.phrases.slice() })),
      }
    }

    extractTtsScalars(tts) {
      const src = tts && typeof tts === 'object' ? tts : {}
      const fallback = { ...FALLBACK_TTS }
      return {
        mode: typeof src.mode === 'string' && src.mode ? src.mode : fallback.mode,
        edgeVoice: typeof src.edgeVoice === 'string' ? src.edgeVoice : fallback.edgeVoice,
        localVoice: typeof src.localVoice === 'string' ? src.localVoice : fallback.localVoice,
        rate: roundTo(clamp(Number.isFinite(Number(src.rate)) ? Number(src.rate) : fallback.rate, 0.70, 1.30), 2),
        pitchHz: clamp(Math.round(Number.isFinite(Number(src.pitchHz)) ? Number(src.pitchHz) : fallback.pitchHz), -20, 20),
        volume: roundTo(clamp(Number.isFinite(Number(src.volume)) ? Number(src.volume) : fallback.volume, 0.50, 1.50), 2),
      }
    }

    _voicesFor(mode) {
      if (!this.settings) return []
      return mode === 'local' ? this.settings.tts.voices.local : this.settings.tts.voices.edge
    }

    _ensureDraftVoices() {
      if (!this.draft || !this.settings) return
      const edge = this.settings.tts.voices.edge
      const local = this.settings.tts.voices.local
      if (this.draft.mode === 'local') {
        if (local.length && !local.some((v) => v.id === this.draft.localVoice)) this.draft.localVoice = local[0].id
        if (!local.length) this.draft.localVoice = ''
      } else {
        if (edge.length && !edge.some((v) => v.id === this.draft.edgeVoice)) this.draft.edgeVoice = edge[0].id
        if (!edge.length) this.draft.edgeVoice = ''
        if (!this.draft.localVoice && local.length) this.draft.localVoice = local[0].id
      }
    }

    // ------------------------------------------------------------------ shells
    focusLater(selector) {
      clearTimeout(this._focusTimer)
      this._focusTimer = setTimeout(() => {
        if (!this.isOpen) return
        let target = selector ? this.panel && this.panel.querySelector(selector) : null
        if (!target) target = this.closeBtn || (this.panel && this.panel.querySelector('button, select, input'))
        if (!target) target = this.panel
        try { target.focus({ preventScroll: true }) } catch { /* ignore */ }
      }, 30)
    }

    renderLoading() {
      this.view = 'loading'
      if (!this.body) return
      this.body.innerHTML = [
        '<div class="settings-state settings-state--loading" id="settings-loading" role="status" aria-live="polite">',
        '  <div class="settings-orbit" aria-hidden="true"><span></span></div>',
        '  <p class="settings-state__title">正在读取设置…</p>',
        '  <p class="settings-state__desc">正在查看已安装的语音与当前的唤醒配置。</p>',
        '  <div class="skeleton" aria-hidden="true"><i></i><i></i><i></i><i class="skeleton--short"></i></div>',
        '</div>',
      ].join('')
    }

    renderLoadError() {
      this.view = 'load-error'
      if (!this.body) return
      this.body.innerHTML = [
        '<div class="settings-state settings-state--error" id="settings-load-error" role="alert">',
        '  <p class="settings-eyebrow">SETTINGS UNAVAILABLE</p>',
        '  <p class="settings-state__title">没能读取 Siri 的设置</p>',
        `  <p class="settings-state__error" id="settings-load-error-message">${escapeHtml(this.loadError)}</p>`,
        '  <p class="settings-state__desc">你的原有设置没有被改动。可以重试，或先关闭这个面板。</p>',
        '  <div class="settings-state__actions"><button type="button" class="settings-btn settings-btn--primary" id="settings-retry" data-settings-action="settings-retry">重试</button></div>',
        '</div>',
      ].join('')
    }

    renderMain(options = {}) {
      if (!this.settings || !this.body) return
      const scrollTop = this.body.scrollTop
      this.view = 'main'
      const ordered = [...this.sections.values()].sort((a, b) => a.order - b.order)
      this.body.innerHTML = `<div class="settings-main" id="settings-main">${ordered.map((section) => `<section class="settings-section" data-section="${escapeHtml(section.id)}" aria-labelledby="settings-${escapeHtml(section.id)}-title">${section.render()}</section>`).join('')}</div>`
      this.body.scrollTop = options.resetScroll ? 0 : scrollTop
      this.updatePreviewUi()
      this.updateTtsFeedback()
      this.updateTtsDirty()
      if (options.focus) this.focusLater(options.focus)
    }

    // ------------------------------------------------------------------ personal wake learning
    renderWakeSection() {
      const wake = this.settings.wake
      const personal = wake.personal
      const scenarios = wake.scenarios
      const active = !!personal.active
      const inconsistent = !active && personal.quality === 'inconsistent'
      const baseThreshold = wake.profileThreshold != null ? wake.profileThreshold : wake.threshold
      const coveredSet = new Set(personal.scenariosCovered)
      const sceneCounts = {}
      let dailyCount = 0
      for (const sample of personal.samples) {
        if (sample.kind !== 'positive') continue
        if (sample.source === 'daily') { dailyCount += 1; continue }
        if (sample.scenario && scenarios.some((s) => s.id === sample.scenario)) sceneCounts[sample.scenario] = (sceneCounts[sample.scenario] || 0) + 1
      }
      const coveredScenarios = scenarios.filter((s) => coveredSet.has(s.id) || sceneCounts[s.id] > 0)
      const coveredCount = Math.max(Number(personal.coveredCount) || 0, coveredScenarios.length)
      const minPos = Math.max(1, Number(personal.minPositives) || 3)
      const minSc = Math.max(1, Number(personal.minScenarios) || 2)
      const samplePct = active ? 100 : clamp(Math.round((personal.positives / minPos) * 100), 0, 100)
      const scenarioPct = active ? 100 : clamp(Math.round((coveredCount / minSc) * 100), 0, 100)
      const engineLabel = /sherpa-onnx-kws/i.test(wake.engine) ? '个人化声学唤醒 · 本地 KWS' : (wake.engine || '本机唤醒')
      const stateReady = wake.ready === true || wake.state === 'ready'
      const stateText = active ? '个人门控已开启' : (inconsistent ? '仍用通用唤醒' : (stateReady ? '引擎已就绪' : (wake.state === 'warming' || wake.state === 'starting' ? '引擎正在准备…' : '引擎暂未就绪')))
      const statusTitle = active ? '正在按你的叫法守听' : (inconsistent ? '这些叫法还没法稳定认出你' : (personal.positives > 0 ? '再学一点，就更懂你的叫法' : '再学一点，让 Siri 记住你的叫法'))
      const progressText = active
        ? `已学 ${personal.positives} 句，覆盖 ${coveredCount} 种情况`
        : (inconsistent
          ? `已学 ${personal.positives} 句，覆盖 ${coveredCount} 种情况 · 样本都保留着`
          : `再学一点：已学 ${personal.positives}/${minPos} 句 · 已覆盖 ${coveredCount}/${minSc} 种情况`)
      const statusDesc = active
        ? (personal.autoCollect
          ? '现在它会按你的声音特征判断是不是你在叫它。还可以继续录更多场景；日常叫醒并接着说指令时，也会在本机继续积累。'
          : '现在它会按你的声音特征判断是不是你在叫它。还可以继续录更多场景，样本越多、情况越全越稳。')
        : (inconsistent
          ? '先不用继续硬加样本。可以清空后按情景卡重录，或暂时继续用通用唤醒；下面的建议会帮你录得更稳。'
          : `不用照着固定稿子读——像平时一样自然叫一声「Siri」就好。至少学够 ${minPos} 句、覆盖 ${minSc} 种情况，就会自动按你的叫法守听。`)
      const gateText = active
        ? `候选阈值 ${formatNumber(personal.candidateThreshold)} + 个人相似度 ≥ ${personal.gateThreshold == null ? '—' : formatNumber(personal.gateThreshold)}`
        : (inconsistent
          ? `当前仍用通用唤醒 · 阈值 ${formatNumber(baseThreshold)} · 个人门控未开启`
          : `当前基础阈值 ${formatNumber(baseThreshold)} · 学够 ${minPos} 句并覆盖 ${minSc} 种情况后自动改用你的叫法门控`)
      const qualityWarning = inconsistent
        ? [
          '<div class="learn-quality-warning" id="wake-quality-warning" role="status">',
          '  <span class="learn-quality-warning__mark" aria-hidden="true">!</span>',
          '  <div class="learn-quality-warning__body">',
          '    <strong>样本差异有点大，暂时没启用个人门控</strong>',
          `    <p>这些叫法样本彼此差异有点大，还没法稳定认出你。现在仍用通用唤醒（阈值 ${escapeHtml(formatNumber(baseThreshold))}）。建议清空已学的声音，再按情景卡重录：每次只叫一声 Siri，尽量在同一安静环境；暂时也可以继续用通用唤醒。</p>`,
          `    <p class="learn-quality-warning__note">已学的 ${personal.positives} 句和覆盖的 ${coveredCount} 种情况都保留着，没有丢；只是它们彼此不够像，不会用来自动拦截你的呼唤。</p>`,
          '  </div>',
          '</div>',
        ].join('')
        : ''
      const secondary = `${wake.engine || '本地 KWS'} · 基础阈值 ${formatNumber(baseThreshold)} · ${wake.keywordsCount} 个发音`
      const resetDisabled = this.learnBusy || this.learning.resetBusy || (personal.positives + personal.negatives === 0 && !active)
      const optionsDisabled = this.learning.optionsBusy || this.learnBusy
      const tags = coveredScenarios.length
        ? coveredScenarios.map((s) => `<span class="learn-tag is-done">${escapeHtml(s.label)}</span>`).join('')
        : '<span class="learn-tag learn-tag--empty">还没有学会的场景</span>'
      const dailyTag = dailyCount > 0 ? `<span class="learn-tag learn-tag--daily">日常继续学 +${dailyCount}</span>` : ''
      const scenarioCards = scenarios.map((scenario) => {
        const count = sceneCounts[scenario.id] || 0
        const done = count > 0 || coveredSet.has(scenario.id)
        const btnLabel = this.learnBusy ? '请稍候…' : (count > 0 ? '再录一句' : '录这一句')
        return [
          `<article class="scenario-card${done ? ' is-done' : ''}" id="scenario-card-${escapeHtml(scenario.id)}" data-scenario-id="${escapeHtml(scenario.id)}">`,
          '  <div class="scenario-card__body">',
          `    <div class="scenario-card__title"><span class="scenario-card__dot" aria-hidden="true"></span><h4>${escapeHtml(scenario.label)}</h4></div>`,
          `    <p class="scenario-card__hint">${escapeHtml(scenario.hint)}</p>`,
          '  </div>',
          '  <div class="scenario-card__foot">',
          `    <span class="scenario-card__count" id="scenario-count-${escapeHtml(scenario.id)}">${count > 0 ? `已录 ${count} 句` : '还没录过'}</span>`,
          `    <button type="button" class="settings-btn settings-btn--ghost settings-btn--small scenario-card__btn" id="btn-learn-${escapeHtml(scenario.id)}" data-settings-action="learn-positive" data-scenario-id="${escapeHtml(scenario.id)}" aria-label="${escapeHtml(`${btnLabel}：${scenario.label}`)}"${this.learnBusy ? ' disabled' : ''}>${escapeHtml(btnLabel)}</button>`,
          '  </div>',
          '</article>',
        ].join('')
      }).join('')
      const optionsState = this.learning.optionsError
        ? `<p class="learn-options__state is-error" id="wake-options-state" role="alert">${escapeHtml(this.learning.optionsError)}</p>`
        : `<p class="learn-options__state" id="wake-options-state" role="status">${escapeHtml(this.learning.optionsMessage || '')}</p>`
      const confirm = this.learning.resetConfirm
        ? [
          '<div class="learn-confirm" id="wake-reset-confirm" role="alert">',
          `  <p>确定清空已学的 ${personal.positives} 句正例和 ${personal.negatives} 句反例吗？清空后 Siri 会回到默认唤醒方式；朗读设置和短语动作不会受影响。</p>`,
          '  <div class="learn-confirm__actions">',
          `    <button type="button" class="settings-btn settings-btn--ghost settings-btn--small" id="btn-wake-reset-cancel" data-settings-action="wake-reset-cancel"${this.learning.resetBusy ? ' disabled' : ''}>先不删</button>`,
          `    <button type="button" class="settings-btn settings-btn--primary settings-btn--small" id="btn-wake-reset-confirm" data-settings-action="wake-reset-confirm"${this.learning.resetBusy ? ' disabled' : ''}>${this.learning.resetBusy ? '正在清空…' : '确认清空'}</button>`,
          '  </div>',
          '</div>',
        ].join('')
        : ''
      return [
        '<div class="settings-section__head">',
        '  <div>',
        '    <p class="settings-eyebrow">PERSONAL VOICE WAKE · LEARN MY VOICE</p>',
        '    <h3 id="settings-wake-title">让 Siri 学我的叫法</h3>',
        '    <p class="settings-desc">不用固定读法。在不同的时候、不同的心情下，自然叫一声「Siri」——它会把你每次的叫法在本机提取成声学特征，样本越多、情况越全，就越懂你。<strong>音频不上传、不进仓库；特征只在本机用来辨认你的叫法</strong>。若开启了「语音历史」，学习录音也会在本机留一份原声 WAV，可在下面随时关闭或清空。</p>',
        '  </div>',
        '</div>',
        `<div class="wake-card learn-card${active ? ' is-active' : ''}${inconsistent ? ' is-inconsistent' : ''}" id="wake-learn-card" data-personal-active="${active ? 'true' : 'false'}" data-personal-quality="${escapeHtml(personal.quality)}">`,
        '  <div class="wake-card__top">',
        `    <div><span class="wake-card__engine" id="wake-engine">${escapeHtml(engineLabel)}</span><p class="wake-card__model" id="wake-model">${escapeHtml(wake.model)}</p></div>`,
        `    <span class="wake-state ${active || stateReady ? 'is-ready' : ''}" id="wake-engine-state"><i aria-hidden="true"></i>${escapeHtml(stateText)}</span>`,
        '  </div>',
        `  <h4 class="learn-card__title" id="wake-status-title">${escapeHtml(statusTitle)}</h4>`,
        `  <p class="learn-card__progress" id="wake-learn-progress">${escapeHtml(progressText)}</p>`,
        `  <p class="learn-card__desc" id="wake-learn-desc">${escapeHtml(statusDesc)}</p>`,
        qualityWarning,
        (active || inconsistent ? '' : [
          '<div class="learn-bars" aria-hidden="true">',
          '  <div class="learn-bar-row"><span>样本</span><div class="learn-bar"><i style="width:' + samplePct + '%"></i></div><b>' + escapeHtml(`${personal.positives}/${minPos}`) + '</b></div>',
          '  <div class="learn-bar-row"><span>情况</span><div class="learn-bar"><i style="width:' + scenarioPct + '%"></i></div><b>' + escapeHtml(`${coveredCount}/${minSc}`) + '</b></div>',
          '</div>',
        ].join('')),
        '  <div class="wake-metrics learn-metrics">',
        `    <div class="wake-metric"><span>已学叫法</span><strong id="wake-positives">${personal.positives} 句</strong><small>${inconsistent ? `反例 ${personal.negatives} 句 · 已保留` : `反例 ${personal.negatives} 句`}</small></div>`,
        `    <div class="wake-metric"><span>覆盖情况</span><strong id="wake-covered">${coveredCount} / ${scenarios.length}</strong><small>${inconsistent ? '样本都还在，只是差异偏大' : (active ? '样本越多、越全越稳' : '至少覆盖 ' + minSc + ' 种')}</small></div>`,
        `    <div class="wake-metric"><span>个人门控</span><strong id="wake-gate-state">${inconsistent ? '仍用通用唤醒' : (active ? '已开启' : '再学一点')}</strong><small id="wake-updated">${personal.updatedAt ? '更新于 ' + escapeHtml(formatDateTime(personal.updatedAt)) : '还没学过'}</small></div>`,
        '  </div>',
        `  <p class="wake-stats learn-gate" id="wake-gate">${escapeHtml(gateText)}</p>`,
        `  <div class="learn-tags" id="wake-covered-tags" aria-label="已学会的场景">${tags}${dailyTag}</div>`,
        `  <p class="wake-stats learn-secondary" id="wake-secondary">${escapeHtml(secondary)}${wake.rounds > 0 ? escapeHtml(' · 旧版固定读法校准记录：第 ' + wake.rounds + ' 轮') : ''}</p>`,
        '</div>',
        this.learning.phase !== 'idle' ? this.renderLearnRecorder() : '',
        `<p class="learn-feedback${this.learning.error ? ' is-error' : (this.learning.messageType === 'ok' ? ' is-ok' : '')}" id="wake-feedback" role="${this.learning.error ? 'alert' : 'status'}" aria-live="polite">${escapeHtml(this.learning.error || this.learning.message || '')}</p>`,
        '<div class="learn-section__head">',
        '  <div>',
        '    <h4>挑一个最像此刻的场景</h4>',
        `    <p class="settings-hint">${scenarios.length} 种情况，可以重复录，不是一次录完就结束。已学过的场景可以再录——样本越多、情况越全越稳。每次只录一句（最长约 3.5 秒），自然叫一声「Siri」就好。</p>`,
        '  </div>',
        `  <span class="scenario-summary" id="wake-scenario-summary">已覆盖 ${coveredCount} / ${scenarios.length} 种</span>`,
        '</div>',
        `<div class="scenario-grid" id="wake-scenarios">${scenarioCards}</div>`,
        '<div class="learn-extra" id="wake-negative-box">',
        '  <div class="learn-extra__text">',
        '    <h4>可选：教它分辨什么时候<em>不是</em>你在叫它</h4>',
        '    <p class="settings-hint">说一句不是叫它的话，或让别人／别的设备说一声「Siri」，帮它分辨不是你的时候。不录也没关系，不会强迫你。</p>',
        '  </div>',
        '  <div class="learn-extra__action">',
        `    <span class="learn-negative-count" id="wake-negative-count">已学反例 ${personal.negatives} 句</span>`,
        `    <button type="button" class="settings-btn settings-btn--ghost settings-btn--small" id="btn-learn-negative" data-settings-action="learn-negative"${this.learnBusy ? ' disabled' : ''}>录一条反例</button>`,
        '  </div>',
        '</div>',
        '<div class="learn-options">',
        '  <label class="learn-toggle" for="wake-auto-collect">',
        `    <input type="checkbox" id="wake-auto-collect" data-learn-option="autoCollect"${personal.autoCollect ? ' checked' : ''}${optionsDisabled ? ' disabled' : ''} aria-describedby="wake-auto-collect-hint">`,
        '    <span class="learn-toggle__track" aria-hidden="true"><i></i></span>',
        '    <span class="learn-toggle__text"><strong>日常叫醒时继续学</strong><small id="wake-auto-collect-hint">开启后，每次正常唤醒并接着说指令时，会把那次声音的声学特征留在本机继续积累，不上传、可随时清空。若开启了「语音历史」，唤醒词和指令的原声也会按下方设置另存在本机。个人门控开启后才会生效。</small></span>',
        '  </label>',
        optionsState,
        '  <div class="learn-danger-zone">',
        `    <button type="button" class="settings-btn settings-btn--text settings-btn--small learn-reset-btn" id="btn-wake-reset" data-settings-action="wake-reset"${resetDisabled ? ' disabled' : ''}>${this.learning.resetBusy ? '正在清空…' : '清空已学的声音'}</button>`,
        '    <span class="settings-hint">只清除学过的声学样本，不会改动朗读设置或短语动作。</span>',
        '  </div>',
        confirm,
        '</div>',
      ].join('')
    }

    renderLearnRecorder() {
      const learning = this.learning
      if (learning.phase === 'saving') {
        return [
          '<div class="learn-recorder learn-recorder--saving" id="learn-recorder" data-phase="saving" role="status" aria-live="polite">',
          '  <div class="settings-orbit" aria-hidden="true"><span></span></div>',
          '  <div>',
          '    <h4 id="learn-rec-title">正在记住这句叫法…</h4>',
          '    <p class="settings-hint">正在本机提取声学特征，不上传。若开启了「语音历史」，这段录音也会在本机另存一份原声；请稍等这一小会儿。</p>',
          '  </div>',
          '</div>',
        ].join('')
      }
      const kind = learning.kind === 'negative' ? 'negative' : 'positive'
      const scenario = this.settings.wake.scenarios.find((s) => s.id === learning.scenario)
      const title = kind === 'negative' ? '正在听你说一句普通的话…' : `正在听你叫「Siri」${scenario ? ' · ' + scenario.label : ''}`
      const hint = kind === 'negative'
        ? '说一句不是叫它的话，或让别人／别的设备说一声 Siri。说完点「说完了」，最长约 3.5 秒。'
        : `${scenario ? scenario.hint : '用平时的方式自然叫一声「Siri」。'} 说完点「说完了」，或等这一小段自动结束。`
      return [
        `<div class="learn-recorder${kind === 'negative' ? ' is-negative' : ''}" id="learn-recorder" data-phase="recording" data-kind="${kind}" data-scenario="${escapeHtml(learning.scenario || '')}" role="group" aria-label="学习录音">`,
        '  <div class="learn-recorder__top">',
        '    <span class="cal-rec-dot" aria-hidden="true"></span>',
        `    <h4 id="learn-rec-title">${escapeHtml(title)}</h4>`,
        '  </div>',
        `  <p class="learn-recorder__hint" id="learn-rec-hint">${escapeHtml(hint)}</p>`,
        '  <div class="cal-progress" id="learn-progress" role="progressbar" aria-label="学习录音进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="cal-progress__fill" id="learn-progress-fill"></div></div>',
        '  <div class="cal-meter-row"><span class="cal-rec-dot" aria-hidden="true"></span><span id="learn-timer" role="timer">约 3.5 秒</span><span class="cal-meter-label">音量</span></div>',
        '  <div class="cal-meter" aria-hidden="true"><div class="cal-meter__fill" id="learn-level-fill"></div></div>',
        '  <div class="learn-recorder__actions">',
        `    <button type="button" class="settings-btn settings-btn--primary settings-btn--small" id="btn-learn-stop" data-settings-action="learn-stop"${learning.stopping ? ' disabled' : ''}>${learning.stopping ? '正在整理录音…' : '说完了'}</button>`,
        `    <button type="button" class="settings-btn settings-btn--ghost settings-btn--small" id="btn-learn-cancel" data-settings-action="learn-cancel"${learning.stopping ? ' disabled' : ''}>取消</button>`,
        '  </div>',
        '</div>',
      ].join('')
    }

    // ------------------------------------------------------------------ TTS section
    renderVoiceOptions(mode) {
      const voices = this._voicesFor(mode)
      if (!voices.length) {
        return `<option value="">${mode === 'local' ? '没有找到可用的本机语音' : '暂时没有可用的在线音色'}</option>`
      }
      const current = mode === 'local' ? this.draft.localVoice : this.draft.edgeVoice
      return voices.map((voice) => `<option value="${escapeHtml(voice.id)}"${voice.id === current ? ' selected' : ''}>${escapeHtml(voice.label || voice.id)}</option>`).join('')
    }

    modeMeta(modeId) {
      return this.settings.tts.modes.find((m) => m.id === modeId) || FALLBACK_MODES.find((m) => m.id === modeId) || FALLBACK_MODES[0]
    }

    selectedVoice(modeId) {
      const list = this._voicesFor(modeId)
      const id = modeId === 'local' ? this.draft.localVoice : this.draft.edgeVoice
      return { voice: list.find((v) => v.id === id) || null, list, id }
    }

    voiceHint(modeId) {
      const { voice, list, id } = this.selectedVoice(modeId)
      if (!list.length) return modeId === 'local' ? '这台电脑上没有找到可用的本机语音；可以选择在线神经音色。' : '暂时没有可用的在线音色。'
      if (!voice) return id ? `当前音色：${id}` : '请从列表中选择一个音色。'
      const parts = []
      if (voice.label) parts.push(voice.label)
      if (voice.locale) parts.push(voice.locale)
      if (voice.gender) parts.push(/女|男|female|male/i.test(voice.gender) && !/声$/.test(voice.gender) ? `${voice.gender}声` : voice.gender)
      if (voice.hint) parts.push(voice.hint)
      return parts.join(' · ') || '已选择'
    }

    renderTtsSection() {
      const tts = this.settings.tts
      const draft = this.draft
      const mode = this.modeMeta(draft.mode)
      const pitchDisabled = draft.mode === 'local'
      const voices = this._voicesFor(draft.mode)
      const voiceDisabled = voices.length === 0
      const fb = this.ttsFeedback
      return [
        '<div class="settings-section__head">',
        '  <div>',
        '    <p class="settings-eyebrow">VOICE &amp; SPEECH ENGINE</p>',
        '    <h3 id="settings-tts-title">朗读驱动</h3>',
        '    <p class="settings-desc">选择朗读的声音、引擎与节奏。自动模式优先在线神经音色，失败时回退本机语音；试听只使用当前草稿，不会保存。</p>',
        '  </div>',
        `  <span class="dirty-pill" id="tts-dirty" hidden>已修改未保存</span>`,
        '</div>',
        '<div class="settings-card tts-card" id="tts-form">',
        '  <div class="field-row">',
        '    <label for="tts-mode">朗读方式</label>',
        '    <div class="field-control">',
        `      <select id="tts-mode" aria-describedby="tts-mode-hint">${tts.modes.map((m) => `<option value="${escapeHtml(m.id)}"${m.id === draft.mode ? ' selected' : ''}>${escapeHtml(m.label)}</option>`).join('')}</select>`,
        `      <p class="field-hint" id="tts-mode-hint">${escapeHtml(mode.hint || '')}</p>`,
        '    </div>',
        '  </div>',
        '  <div class="field-row">',
        `    <label for="tts-voice">${draft.mode === 'local' ? '本机音色' : '神经音色'}</label>`,
        '    <div class="field-control">',
        `      <select id="tts-voice"${voiceDisabled ? ' disabled' : ''} aria-describedby="tts-voice-hint">${this.renderVoiceOptions(draft.mode)}</select>`,
        `      <p class="field-hint" id="tts-voice-hint">${escapeHtml(this.voiceHint(draft.mode))}</p>`,
        '    </div>',
        '  </div>',
        '  <div class="field-row field-row--range">',
        '    <label for="tts-rate">语速</label>',
        '    <div class="field-control field-control--range">',
        `      <input type="range" id="tts-rate" min="0.70" max="1.30" step="0.01" value="${escapeHtml(formatNumber(draft.rate))}" aria-label="语速" aria-valuetext="${escapeHtml(formatNumber(draft.rate))} 倍">`,
        `      <output id="tts-rate-value" for="tts-rate">${escapeHtml(formatNumber(draft.rate))}×</output>`,
        '      <p class="field-hint" id="tts-rate-hint">1.00× 是标准语速；略慢一点通常更从容。</p>',
        '    </div>',
        '  </div>',
        '  <div class="field-row field-row--range">',
        '    <label for="tts-pitch">音调</label>',
        '    <div class="field-control field-control--range">',
        `      <input type="range" id="tts-pitch" min="-20" max="20" step="1" value="${escapeHtml(draft.pitchHz)}" aria-label="音调"${pitchDisabled ? ' disabled' : ''} aria-valuetext="${escapeHtml(`${draft.pitchHz >= 0 ? '+' : ''}${draft.pitchHz} 赫兹`)}">`,
        `      <output id="tts-pitch-value" for="tts-pitch">${escapeHtml(`${draft.pitchHz >= 0 ? '+' : ''}${draft.pitchHz} Hz`)}</output>`,
        `      <p class="field-hint" id="tts-pitch-hint">${pitchDisabled ? '本机语音不支持音调调节（由 Windows 语音决定）。' : '微调朗读的音高，正数更高，负数更低；只影响在线神经音色。'}</p>`,
        '    </div>',
        '  </div>',
        '  <div class="field-row field-row--range">',
        '    <label for="tts-volume">音量</label>',
        '    <div class="field-control field-control--range">',
        `      <input type="range" id="tts-volume" min="0.50" max="1.50" step="0.05" value="${escapeHtml(formatNumber(draft.volume))}" aria-label="音量" aria-valuetext="${escapeHtml(`${Math.round(draft.volume * 100)} %`)}">`,
        `      <output id="tts-volume-value" for="tts-volume">${escapeHtml(`${Math.round(draft.volume * 100)}%`)}</output>`,
        '      <p class="field-hint" id="tts-volume-hint">50%–150%，同时用于普通朗读与试听；100% 为原始响度。</p>',
        '    </div>',
        '  </div>',
        '</div>',
        '<div class="tts-actions">',
        `  <button type="button" class="settings-btn settings-btn--ghost" id="btn-tts-preview" data-settings-action="tts-preview" aria-pressed="false">试听</button>`,
        `  <button type="button" class="settings-btn settings-btn--primary" id="btn-tts-save" data-settings-action="tts-save">保存设置</button>`,
        `  <button type="button" class="settings-btn settings-btn--text" id="btn-tts-defaults" data-settings-action="tts-defaults">恢复默认</button>`,
        '</div>',
        ` <p class="tts-preview-state" id="tts-preview-state" role="status" aria-live="polite"></p>`,
        ` <p class="tts-feedback${fb && fb.type === 'error' ? ' is-error' : ''}" id="tts-feedback" role="status" aria-live="polite">${fb ? escapeHtml(fb.text) : ''}</p>`,
      ].join('')
    }

    // ------------------------------------------------------------------ fixed phrase actions
    renderPhrasesSection() {
      const draft = this.phrasesDraft
      if (!draft) return ''
      const fb = this.phrasesFeedback
      const saving = this.phrasesSaving
      const dirty = this.isPhrasesDirty()
      return [
        '<div class="settings-section__head">',
        '  <div>',
        '    <p class="settings-eyebrow">FIXED PHRASE ACTIONS</p>',
        '    <h3 id="settings-phrases-title">短语动作</h3>',
        '    <p class="settings-desc">说一句固定的话，让 Siri 做一件小事。整句匹配，忽略大小写、空格和标点，也可以带「吧 / 啦 / 呀」这样的语气尾词；<strong>自定义短语会优先于其它本地技能</strong>，请别和常用指令冲突。</p>',
        '  </div>',
        `  <span class="dirty-pill" id="phrases-dirty"${dirty ? '' : ' hidden'}>已修改未保存</span>`,
        '</div>',
        '<div class="phrases-list" id="phrases-list">',
        draft.actions.map((action) => this.renderPhraseAction(action)).join(''),
        '</div>',
        '<div class="phrases-actions">',
        `  <button type="button" class="settings-btn settings-btn--text settings-btn--small" id="btn-phrases-defaults-all" data-settings-action="phrase-reset-all"${saving ? ' disabled' : ''}>全部恢复默认</button>`,
        `  <button type="button" class="settings-btn settings-btn--primary" id="btn-phrases-save" data-settings-action="phrase-save"${saving ? ' disabled' : ''}>${saving ? '保存中…' : '保存短语'}</button>`,
        '</div>',
        ` <p class="tts-feedback${fb && fb.type === 'error' ? ' is-error' : (fb && fb.type === 'ok' ? ' is-ok' : '')}" id="phrases-feedback" role="${fb && fb.type === 'error' ? 'alert' : 'status'}" aria-live="polite">${fb ? escapeHtml(fb.text) : ''}</p>`,
        '<p class="settings-hint phrases-note">这里只绑定「退下 / 打开设置 / 开始新对话」三个安全的固定动作，不支持任意命令。「退下」会先应一声再隐藏，之后叫 Siri、点托盘或渡口 DOCK 都能召回。</p>',
      ].join('')
    }

    renderPhraseAction(action) {
      const id = action.id
      const safeId = escapeHtml(id)
      const saving = this.phrasesSaving
      const disabled = saving ? ' disabled' : ''
      const inputValue = this.phraseInputs[id] != null ? this.phraseInputs[id] : ''
      const error = this.phraseErrors[id] || ''
      const chips = action.phrases.length
        ? action.phrases.map((phrase, index) => [
          '<span class="phrase-chip">',
          `<span class="phrase-chip__text">${escapeHtml(phrase)}</span>`,
          `<button type="button" class="phrase-chip__x" data-settings-action="phrase-remove" data-action-id="${safeId}" data-index="${index}" title="删除「${escapeHtml(phrase)}」" aria-label="删除短语：${escapeHtml(phrase)}"${disabled}>×</button>`,
          '</span>',
        ].join('')).join('')
        : '<span class="phrase-empty">还没有短语，在下面输入一句再添加。</span>'
      return [
        `<div class="phrase-card" id="phrase-card-${safeId}" data-phrase-action="${safeId}">`,
        '  <div class="phrase-card__head">',
        `    <div><h4>${escapeHtml(action.label)}</h4><p class="phrase-card__desc">${escapeHtml(action.description)}</p></div>`,
        `    <button type="button" class="phrase-default-btn" id="btn-phrase-default-${safeId}" data-settings-action="phrase-reset-action" data-action-id="${safeId}"${disabled}>恢复默认</button>`,
        '  </div>',
        `  <p class="phrase-reply"><span>应答</span>「${escapeHtml(action.reply)}」</p>`,
        `  <div class="phrase-chips" id="phrase-chips-${safeId}" role="list" aria-label="${escapeHtml(action.label)}的短语">${chips}</div>`,
        '  <div class="phrase-add-row">',
        `    <label class="sr-only" for="phrase-input-${safeId}">给「${escapeHtml(action.label)}」添加短语</label>`,
        `    <input type="text" class="phrase-input" id="phrase-input-${safeId}" data-phrase-input="${safeId}" value="${escapeHtml(inputValue)}" placeholder="输入一句新短语（1–24 字）" maxlength="${MAX_PHRASE_CHARS}" autocomplete="off" spellcheck="false" aria-describedby="phrase-error-${safeId}"${disabled}>`,
        `    <button type="button" class="settings-btn settings-btn--ghost settings-btn--small" id="btn-phrase-add-${safeId}" data-settings-action="phrase-add" data-action-id="${safeId}"${disabled}>添加</button>`,
        '  </div>',
        `  <p class="phrase-error" id="phrase-error-${safeId}" role="alert"${error ? '' : ' hidden'}>${escapeHtml(error)}</p>`,
        `  <div class="phrase-meta"><span id="phrase-count-${safeId}">已添加 ${action.phrases.length} / ${MAX_PHRASES_PER_ACTION} 条</span><span>默认 ${action.defaults.length} 条 · 中文或英文均可</span></div>`,
        '</div>',
      ].join('')
    }

    // ------------------------------------------------------------------ local voice history
    renderVoiceHistorySection() {
      const h = this.settings.voiceHistory
      const st = this.history
      const available = h.available !== false
      const busy = st.saving || st.clearing || st.opening || this.learnBusy
      const countsZero = h.interactions === 0 && h.learning === 0
      const feedback = st.error || st.message
      const feedbackClass = st.error ? ' is-error' : (st.messageType === 'ok' ? ' is-ok' : '')
      const confirm = st.clearConfirm && available
        ? [
          '<div class="history-confirm" id="history-clear-confirm" role="alert">',
          `  <p>确定清空本机保存的 ${h.interactions} 次语音交互和 ${h.learning} 条学习录音吗？清空后无法恢复；保存开关和学过的声音特征不会改变。</p>`,
          '  <div class="history-confirm__actions">',
          `    <button type="button" class="settings-btn settings-btn--ghost settings-btn--small" id="btn-history-clear-cancel" data-settings-action="history-clear-cancel"${st.clearing ? ' disabled' : ''}>先不清空</button>`,
          `    <button type="button" class="settings-btn settings-btn--primary settings-btn--small" id="btn-history-clear-confirm" data-settings-action="history-clear-confirm"${st.clearing ? ' disabled' : ''}>${st.clearing ? '正在清空…' : '确认清空'}</button>`,
          '  </div>',
          '</div>',
        ].join('')
        : ''
      return [
        '<div class="settings-section__head">',
        '  <div>',
        '    <p class="settings-eyebrow">LOCAL VOICE HISTORY</p>',
        '    <h3 id="settings-voice-history-title">语音历史</h3>',
        '    <p class="settings-desc">每次成功唤醒（从唤醒词开始）、你说出的指令，以及情景学习/反例的原始录音，会以 WAV 存到本机，并记录转写/回答/时间，方便回看和后续迭代。<strong>只在本机，不上传、不进仓库。</strong></p>',
        '  </div>',
        '</div>',
        `<div class="settings-card history-card${available ? '' : ' is-unavailable'}" id="voice-history-card" data-history-available="${available ? 'true' : 'false'}">`,
        available ? [
          '<div class="history-switch-row">',
          '  <label class="learn-toggle history-toggle" for="voice-history-enabled">',
          `    <input type="checkbox" id="voice-history-enabled" data-history-option="enabled"${h.enabled ? ' checked' : ''}${busy ? ' disabled' : ''} aria-describedby="voice-history-toggle-hint">`,
          '    <span class="learn-toggle__track" aria-hidden="true"><i></i></span>',
          '    <span class="learn-toggle__text"><strong>保存本机语音历史</strong><small id="voice-history-toggle-hint">关闭后不再保存新的交互或学习录音；已经保存的文件不会被删除。历史里的转写、回答和时间也只留在本机。</small></span>',
          '  </label>',
          '</div>',
          `<p class="history-stats" id="voice-history-stats">已保存 ${h.interactions} 次语音交互 · ${h.learning} 条学习录音 · ${formatHistoryBytes(h.bytes)}</p>`,
          `<p class="history-path" id="voice-history-path" title="${escapeHtml(h.dir)}">${escapeHtml(h.dir ? '保存位置：' + h.dir : '保存位置：本机 Siri 数据目录下的 voice-history')}</p>`,
          `<p class="settings-hint history-limit">最多保留 ${h.maxInteractions} 次交互与 ${h.maxLearning} 条学习录音，超出后会自动清理最旧的；只保存唤醒后的指令和主动录音，不记录待机时的声音。</p>`,
          '<div class="history-actions">',
          `  <button type="button" class="settings-btn settings-btn--ghost" id="btn-history-open" data-settings-action="history-open"${busy ? ' disabled' : ''}>${st.opening ? '正在打开…' : '打开历史文件夹'}</button>`,
          `  <button type="button" class="settings-btn settings-btn--text history-clear-btn" id="btn-history-clear" data-settings-action="history-clear"${busy || countsZero ? ' disabled' : ''}>清空历史</button>`,
          '</div>',
          confirm,
          `<p class="tts-feedback history-feedback${feedbackClass}" id="history-feedback" role="${st.error ? 'alert' : 'status'}" aria-live="polite">${escapeHtml(feedback)}</p>`,
        ].join('') : '<p class="settings-hint history-unavailable" id="history-unavailable" role="status">这一版后端还没有提供语音历史。其它设置仍可正常使用，更新 Siri 后这里会出现开关和统计。</p>',
        '</div>',
      ].join('')
    }

    _q(selector) { return this.body && this.body.querySelector(selector) }

    updateTtsMeta() {
      if (!this.settings || !this.draft) return
      const modeEl = this._q('#tts-mode')
      if (!modeEl) return
      const mode = this.modeMeta(this.draft.mode)
      const hintEl = this._q('#tts-mode-hint')
      if (hintEl) hintEl.textContent = mode.hint || ''
      const voiceLabel = this._q('label[for="tts-voice"]')
      if (voiceLabel) voiceLabel.textContent = this.draft.mode === 'local' ? '本机音色' : '神经音色'
      const voiceEl = this._q('#tts-voice')
      if (voiceEl) {
        voiceEl.innerHTML = this.renderVoiceOptions(this.draft.mode)
        voiceEl.disabled = this._voicesFor(this.draft.mode).length === 0
        const current = this.draft.mode === 'local' ? this.draft.localVoice : this.draft.edgeVoice
        if (current) voiceEl.value = current
      }
      const voiceHint = this._q('#tts-voice-hint')
      if (voiceHint) voiceHint.textContent = this.voiceHint(this.draft.mode)
      const pitch = this._q('#tts-pitch')
      const pitchHint = this._q('#tts-pitch-hint')
      const local = this.draft.mode === 'local'
      if (pitch) pitch.disabled = local
      if (pitchHint) pitchHint.textContent = local ? '本机语音不支持音调调节（由 Windows 语音决定）。' : '微调朗读的音高，正数更高，负数更低；只影响在线神经音色。'
    }

    updateTtsRangeOutputs() {
      if (!this.draft) return
      const rate = this._q('#tts-rate'); const rateOut = this._q('#tts-rate-value')
      if (rate) { rate.value = formatNumber(this.draft.rate); rate.setAttribute('aria-valuetext', `${formatNumber(this.draft.rate)} 倍`) }
      if (rateOut) rateOut.textContent = `${formatNumber(this.draft.rate)}×`
      const pitch = this._q('#tts-pitch'); const pitchOut = this._q('#tts-pitch-value')
      if (pitch) { pitch.value = String(this.draft.pitchHz); pitch.setAttribute('aria-valuetext', `${this.draft.pitchHz >= 0 ? '+' : ''}${this.draft.pitchHz} 赫兹`) }
      if (pitchOut) pitchOut.textContent = `${this.draft.pitchHz >= 0 ? '+' : ''}${Math.round(this.draft.pitchHz)} Hz`
      const volume = this._q('#tts-volume'); const volumeOut = this._q('#tts-volume-value')
      if (volume) { volume.value = formatNumber(this.draft.volume); volume.setAttribute('aria-valuetext', `${Math.round(this.draft.volume * 100)} %`) }
      if (volumeOut) volumeOut.textContent = `${Math.round(this.draft.volume * 100)}%`
    }

    isTtsDirty() {
      if (!this.draft || !this.savedTts) return false
      for (const key of TTS_SCALAR_KEYS) {
        if (key === 'rate' || key === 'pitchHz' || key === 'volume') {
          if (Math.abs(Number(this.draft[key]) - Number(this.savedTts[key])) > 0.0001) return true
        } else if (String(this.draft[key]) !== String(this.savedTts[key])) return true
      }
      return false
    }

    updateTtsDirty() {
      const dirty = this._q('#tts-dirty')
      if (dirty) dirty.hidden = !this.isTtsDirty()
      const save = this._q('#btn-tts-save')
      if (save) {
        save.disabled = !!this.ttsSaving
        save.textContent = this.ttsSaving ? '保存中…' : '保存设置'
      }
    }

    updateTtsFeedback() {
      const el = this._q('#tts-feedback')
      if (!el) return
      const fb = this.ttsFeedback
      el.textContent = fb ? fb.text : ''
      el.classList.toggle('is-error', !!(fb && fb.type === 'error'))
      el.classList.toggle('is-ok', !!(fb && fb.type === 'ok'))
      el.setAttribute('role', fb && fb.type === 'error' ? 'alert' : 'status')
    }

    updatePreviewUi() {
      const btn = this._q('#btn-tts-preview')
      const stateEl = this._q('#tts-preview-state')
      if (btn) {
        btn.disabled = !!this.previewLoading || !this.draft
        btn.textContent = this.previewActive ? '停止试听' : (this.previewLoading ? '准备试听…' : '试听')
        btn.setAttribute('aria-pressed', this.previewActive ? 'true' : 'false')
        btn.title = this.previewActive ? '停止试听（不会保存当前草稿）' : '用当前草稿试听，不会保存'
      }
      if (stateEl) {
        let text = '试听只使用当前草稿，不会保存设置。'
        if (this.previewError) text = `试听失败：${this.previewError}`
        else if (this.previewLoading) text = '正在准备试听…'
        else if (this.previewActive) text = '正在试听当前设置…（点击「停止试听」可结束）'
        stateEl.textContent = text
        stateEl.classList.toggle('is-error', !!this.previewError)
        stateEl.classList.toggle('is-active', !!(this.previewActive || this.previewLoading))
      }
    }

    syncTtsControlsFromDraft() {
      if (!this.settings || !this.draft) return
      const modeEl = this._q('#tts-mode')
      if (modeEl) modeEl.value = this.draft.mode
      this.updateTtsMeta()
      this.updateTtsRangeOutputs()
      this.updateTtsDirty()
      this.updatePreviewUi()
      this.updateTtsFeedback()
    }

    // ------------------------------------------------------------------ events
    _onBodyInput(event) {
      const target = event.target
      if (!target) return
      if (target.matches && target.matches('[data-phrase-input]')) {
        if (this.phrasesSaving) return
        const id = target.getAttribute('data-phrase-input')
        this.phraseInputs[id] = target.value
        if (this.phraseErrors[id]) {
          this.phraseErrors[id] = ''
          this._setPhraseErrorDom(id, '')
        }
        this._hideLeaveGuard()
        return
      }
      if (!this.draft) return
      if (target.id === 'tts-rate') {
        this.draft.rate = roundTo(clamp(Number(target.value), 0.70, 1.30), 2)
        this._ttsEdited()
      } else if (target.id === 'tts-pitch') {
        this.draft.pitchHz = clamp(Math.round(Number(target.value)), -20, 20)
        this._ttsEdited()
      } else if (target.id === 'tts-volume') {
        this.draft.volume = roundTo(clamp(Number(target.value), 0.50, 1.50), 2)
        this._ttsEdited()
      }
    }

    _onBodyChange(event) {
      const target = event.target
      if (!target) return
      if (target.id === 'wake-auto-collect') {
        void this.setAutoCollect(target.checked)
        return
      }
      if (target.id === 'voice-history-enabled') {
        void this.setVoiceHistoryEnabled(target.checked)
        return
      }
      if (!this.draft) return
      if (target.id === 'tts-mode') {
        const mode = this.modeMeta(target.value)
        this.draft.mode = mode.id
        this._ensureDraftVoices()
        this.stopPreview({ quiet: true })
        this.previewError = ''
        this.ttsFeedback = null
        this._hideLeaveGuard()
        this.updateTtsMeta()
        this.updateTtsDirty()
        this.updatePreviewUi()
        this.updateTtsFeedback()
      } else if (target.id === 'tts-voice') {
        if (this.draft.mode === 'local') this.draft.localVoice = target.value
        else this.draft.edgeVoice = target.value
        this._ttsEdited()
      }
    }

    _onBodyKeydown(event) {
      const target = event.target
      if (!target || !target.matches || !target.matches('[data-phrase-input]')) return
      if (event.key !== 'Enter' || event.isComposing) return
      event.preventDefault()
      this._submitPhraseInput(target.getAttribute('data-phrase-input'))
    }

    _ttsEdited() {
      // Any draft edit invalidates an in-flight or playing preview; never auto-save.
      this._hideLeaveGuard()
      this.stopPreview({ quiet: true })
      this.previewError = ''
      this.ttsFeedback = null
      this.updateTtsRangeOutputs()
      this.updateTtsDirty()
      this.updateTtsFeedback()
      this.updatePreviewUi()
      // refresh voice hint if the voice select changed
      const hint = this._q('#tts-voice-hint')
      if (hint) hint.textContent = this.voiceHint(this.draft.mode)
    }

    _onBodyClick(event) {
      const target = event.target && event.target.closest ? event.target.closest('[data-settings-action]') : null
      if (!target || !this.body || !this.body.contains(target) || target.disabled) return
      event.preventDefault()
      const action = target.getAttribute('data-settings-action')
      if (this.learnBusy && action !== 'learn-stop' && action !== 'learn-cancel') return
      if (this.learning.resetBusy) return
      if (this.phrasesSaving && action && action.indexOf('phrase-') === 0) return
      this._hideLeaveGuard()
      switch (action) {
        case 'settings-retry': this.retryLoad(); break
        case 'learn-positive': void this.startLearnRecording('positive', target.getAttribute('data-scenario-id')); break
        case 'learn-negative': void this.startLearnRecording('negative', 'negative'); break
        case 'learn-stop': this.stopLearnRecording(); break
        case 'learn-cancel': this.cancelLearnRecording(); break
        case 'wake-reset': this.openResetConfirm(); break
        case 'wake-reset-cancel': this.cancelResetConfirm(); break
        case 'wake-reset-confirm': void this.confirmResetPersonal(); break
        case 'history-open': void this.openVoiceHistoryFolder(); break
        case 'history-clear': this.openHistoryClearConfirm(); break
        case 'history-clear-cancel': this.cancelHistoryClearConfirm(); break
        case 'history-clear-confirm': void this.confirmClearVoiceHistory(); break
        case 'phrase-add': this._submitPhraseInput(target.getAttribute('data-action-id')); break
        case 'phrase-remove': this._removePhrase(target.getAttribute('data-action-id'), Number(target.getAttribute('data-index'))); break
        case 'phrase-reset-action': this.restorePhraseDefaults(target.getAttribute('data-action-id')); break
        case 'phrase-reset-all': this.restoreAllPhraseDefaults(); break
        case 'phrase-save': void this.savePhrases(); break
        case 'tts-preview': void this.togglePreview(); break
        case 'tts-save': void this.saveTts(); break
        case 'tts-defaults': this.restoreTtsDefaults(); break
        default: break
      }
    }

    // ------------------------------------------------------------------ TTS preview/save/defaults
    _stopVoiceForPreview() {
      try { this.hooks.stopNarration?.() } catch { /* ignore */ }
    }

    stopPreview({ quiet = false } = {}) {
      this._previewSeq += 1
      const wasActive = this.previewActive || this.previewAudioStarting
      const wasLoading = this.previewLoading
      this.previewLoading = false
      this.previewActive = false
      this.previewAudioStarting = false
      if (wasActive) {
        // Starting a draft change / closing must silence the preview immediately.
        try { this.voice?.stopSpeech?.() } catch { /* ignore */ }
      } else if (wasLoading) {
        try { this.voice?.stopSpeech?.() } catch { /* ignore */ }
      }
      if (!quiet) this.previewError = ''
      this.updatePreviewUi()
    }

    notifySpeechEnd() {
      if (!this.previewActive && !this.previewAudioStarting) return
      this.previewActive = false
      this.previewAudioStarting = false
      this.updatePreviewUi()
    }

    async togglePreview() {
      if (this.previewActive) { this.stopPreview(); return }
      if (this.previewLoading) return
      await this.startPreview()
    }

    async startPreview() {
      if (!this.settings || !this.draft || this.ttsSaving) return
      const problem = this.validateDraft()
      if (problem) {
        this.previewError = problem
        this.updatePreviewUi()
        this.hooks.toast?.(problem, 3200)
        return
      }
      const seq = ++this._previewSeq
      this.previewError = ''
      this.previewLoading = true
      this.previewActive = false
      this.previewAudioStarting = false
      this.updatePreviewUi()
      // Stop any normal narration/previous preview before requesting new audio.
      this._stopVoiceForPreview()
      if (seq !== this._previewSeq || !this.isOpen) return
      this.previewLoading = true
      this.updatePreviewUi()
      try {
        const settings = this.extractTtsScalars(this.draft)
        const res = await ptr(this.bridge.call('ttsPreview', { settings, text: DEFAULT_PREVIEW_TEXT }))
        if (seq !== this._previewSeq || !this.isOpen) return
        if (!res || !res.audio) throw new Error('试听没有返回音频。')
        this.previewLoading = false
        this.previewAudioStarting = true
        this.updatePreviewUi()
        const started = await this.voice.playAudio(res.audio, { volume: Number(this.draft.volume) })
        this.previewAudioStarting = false
        if (seq !== this._previewSeq || !this.isOpen) {
          try { this.voice.stopSpeech() } catch { /* ignore */ }
          return
        }
        if (started === false) { this.previewActive = false; this.updatePreviewUi(); return }
        this.previewActive = true
        this.previewLoading = false
        this.updatePreviewUi()
      } catch (error) {
        this.previewAudioStarting = false
        if (seq !== this._previewSeq || !this.isOpen) return
        this.previewLoading = false
        this.previewActive = false
        this.previewError = cleanError(error, '试听暂时没能响起，请再试一次。')
        this.updatePreviewUi()
        this.hooks.toast?.(`试听暂时没能响起：${this.previewError}`, 3200)
      }
    }

    validateDraft() {
      if (!this.settings || !this.draft) return '设置还没有读取完成。'
      const d = this.draft
      const mode = this.settings.tts.modes.find((m) => m.id === d.mode)
      if (!mode) return '请选择一种有效的朗读方式。'
      const list = this._voicesFor(d.mode)
      const selected = d.mode === 'local' ? d.localVoice : d.edgeVoice
      if (!list.length) return d.mode === 'local' ? '这台电脑上没有找到可用的本机语音，请改用在线神经音色。' : '暂时没有可用的在线音色。'
      if (!list.some((v) => v.id === selected)) return '请选择一个可用的朗读音色。'
      if (!Number.isFinite(d.rate) || d.rate < 0.70 || d.rate > 1.30) return '语速需要在 0.70× 到 1.30× 之间。'
      if (!Number.isFinite(d.pitchHz) || d.pitchHz < -20 || d.pitchHz > 20) return '音调需要在 -20 Hz 到 +20 Hz 之间。'
      if (!Number.isFinite(d.volume) || d.volume < 0.50 || d.volume > 1.50) return '音量需要在 50% 到 150% 之间。'
      return ''
    }

    async saveTts() {
      if (this.ttsSaving || !this.settings || !this.draft) return
      const validation = this.validateDraft()
      if (validation) {
        this.ttsFeedback = { type: 'error', text: validation }
        this.updateTtsFeedback()
        this.hooks.toast?.(validation, 3200)
        return
      }
      this.stopPreview({ quiet: true })
      this.ttsSaving = true
      this.ttsFeedback = null
      this.updateTtsDirty()
      try {
        const payload = this.extractTtsScalars(this.draft)
        const res = await ptr(this.bridge.call('setTtsSettings', payload))
        if (!res || res.ok !== true) throw new Error((res && res.message) || '保存没有成功，请稍后再试。')
        const nextTts = res.tts ? this.normalizeTts(res.tts, this.settings.tts) : { ...this.settings.tts, ...payload }
        this.settings.tts = nextTts
        this.savedTts = this.extractTtsScalars(nextTts)
        this.draft = { ...this.savedTts }
        this.ttsSaving = false
        this.ttsFeedback = { type: 'ok', text: '已保存' }
        try { this.hooks.onSavedTts?.(nextTts) } catch { /* ignore */ }
        this.renderMain({ focus: '#btn-tts-save' })
      } catch (error) {
        this.ttsSaving = false
        this.ttsFeedback = { type: 'error', text: cleanError(error, '保存失败，请稍后再试。') }
        this.updateTtsDirty()
        this.updateTtsFeedback()
      }
    }

    restoreTtsDefaults() {
      if (!this.settings || !this.defaults) return
      this.stopPreview({ quiet: true })
      this.draft = { ...this.defaults.tts }
      this._ensureDraftVoices()
      this.previewError = ''
      this.ttsFeedback = { type: 'neutral', text: '已填入默认值，尚未保存。' }
      this.syncTtsControlsFromDraft()
      this.hooks.announce?.('已恢复默认朗读设置，尚未保存。')
    }

    // ------------------------------------------------------------------ personal wake learning
    setCalBusy(active) {
      const next = !!active
      if (this.learnBusy === next) return
      this.learnBusy = next
      try { this.hooks.onCalibrationActiveChange?.(next) } catch { /* ignore */ }
    }

    createRecorder(kind, maxMs, scenario) {
      const testHooks = typeof window !== 'undefined' ? window.__siriSettingsTestHooks : null
      if (testHooks && typeof testHooks.createRecorder === 'function') {
        const recorder = testHooks.createRecorder({ mock: this.mock, kind, maxMs, scenario })
        if (recorder && typeof recorder.start === 'function') return recorder
      }
      const lib = typeof window !== 'undefined' ? window.SiriMicRecorder : null
      if (!lib) throw new Error('录音组件还没有准备好，请刷新页面后再试。')
      return this.mock ? new lib.MockMicRecorder() : new lib.MicRecorder()
    }

    _learningFocusSelector(kind, scenario) {
      if (kind === 'negative') return '#btn-learn-negative'
      const id = String(scenario || '')
      if (this.settings && this.settings.wake.scenarios.some((s) => s.id === id)) return '#btn-learn-' + id
      return '#wake-feedback'
    }

    updateLearnProgress(progress) {
      const p = progress || {}
      const fraction = clamp(Number(p.fraction) || 0, 0, 1)
      const bar = this._q('#learn-progress')
      const fill = this._q('#learn-progress-fill')
      const timer = this._q('#learn-timer')
      const meter = this._q('#learn-level-fill')
      if (bar) bar.setAttribute('aria-valuenow', String(Math.round(fraction * 100)))
      if (fill) fill.style.width = `${Math.round(fraction * 100)}%`
      if (timer) {
        const remaining = Math.max(0, Math.round(Number(p.remainingMs) || 0))
        if (fraction >= 1) timer.textContent = '已录满，正在整理…'
        else if (remaining < 1000) timer.textContent = '还剩不到 1 秒'
        else timer.textContent = `还可以叫约 ${Math.ceil(remaining / 1000)} 秒`
      }
      if (meter) {
        const level = clamp(Number(p.level) || 0, 0, 1)
        meter.style.width = `${Math.round(level * 100)}%`
        const wrap = meter.parentElement
        if (wrap) wrap.classList.toggle('is-quiet', level < 0.08)
      }
    }

    _applyLearnPersonal(res) {
      if (!this.settings || !this.settings.wake) return
      const wake = this.settings.wake
      let personal = wake.personal
      if (res && res.personal) personal = this.normalizePersonal(res.personal)
      else if (res && res.wake) {
        const normalized = this.normalizeWake(res.wake)
        this.settings.wake = normalized
        return
      }
      wake.personal = personal
      const base = wake.profileThreshold != null ? wake.profileThreshold : wake.threshold
      wake.effectiveThreshold = personal.active ? Math.min(base, personal.candidateThreshold != null ? personal.candidateThreshold : 0.10) : base
    }

    _showLearnError(error, kind = null, scenario = null) {
      this._learnSeq += 1
      if (this.learning.recorder) {
        try { this.learning.recorder.cancel?.('录音已取消。') } catch { /* ignore */ }
      }
      const message = cleanError(error, '这句还没有学会，请再试一次。')
      this.learning = this._newLearning()
      this.learning.error = message
      this.setCalBusy(false)
      this.renderMain()
      this.focusLater(this._learningFocusSelector(kind, scenario))
      this.hooks.toast?.(message, 3200)
      this.hooks.announce?.(message)
    }

    async startLearnRecording(kind = 'positive', scenario = 'normal') {
      if (this.learnBusy || !this.settings || !this.isOpen) return
      const recordKind = kind === 'negative' ? 'negative' : 'positive'
      const scenarioId = recordKind === 'negative' ? 'negative' : String(scenario || '')
      if (recordKind === 'positive' && !this.settings.wake.scenarios.some((s) => s.id === scenarioId)) return
      const maxMs = LEARN_RECORD_MAX_MS
      let recorder
      try {
        recorder = this.createRecorder(recordKind, maxMs, scenarioId)
      } catch (error) {
        this._showLearnError(error, recordKind, scenarioId)
        return
      }
      const seq = ++this._learnSeq
      this.stopPreview({ quiet: true })
      this._hideLeaveGuard()
      this.learning = this._newLearning()
      this.learning.phase = 'recording'
      this.learning.kind = recordKind
      this.learning.scenario = scenarioId
      this.learning.recorder = recorder
      this.learning.stopping = false
      this.setCalBusy(true)
      this.renderMain()
      this.focusLater('#btn-learn-stop')
      try {
        const result = await recorder.start({
          maxMs,
          onProgress: (progress) => {
            if (seq !== this._learnSeq || !this.isOpen) return
            if (this.learning.phase !== 'recording') return
            this.updateLearnProgress(progress)
          },
        })
        if (seq !== this._learnSeq || !this.isOpen) return
        this.learning.recorder = null
        this.learning.stopping = false
        const pcm = result && result.pcm
        const pcmBytes = pcm && (pcm.byteLength || pcm.length || 0)
        if (!result || !pcm || pcmBytes < 2 || !(Number(result.durationMs) >= LEARN_MIN_RECORDING_MS)) {
          this._showLearnError(new Error(recordKind === 'negative' ? '录音太短了，再说一句普通的话试试。' : '录音太短了，再叫一声「Siri」试试。'), recordKind, scenarioId)
          return
        }
        this.learning.phase = 'saving'
        this.renderMain()
        let res
        try {
          res = await ptr(this.bridge.call('kwsLearnSample', {
            kind: recordKind,
            scenario: scenarioId,
            pcm,
            sampleRate: Number(result.sampleRate) || 16000,
          }))
        } catch (error) {
          if (seq !== this._learnSeq || !this.isOpen) return
          this._showLearnError(error, recordKind, scenarioId)
          return
        }
        const stale = seq !== this._learnSeq || !this.isOpen
        if (stale) {
          // The backend may still have saved and activated personalization after the
          // user closed the panel while "正在记住…" was in flight. Mirror it to app
          // so an already-listening KWS stream is refreshed at the next opportunity.
          if (res && res.ok === true && res.personal) {
            try {
              this.hooks.onWakePersonalChange?.({
                personal: this.normalizePersonal(res.personal),
                scenarios: this.settings ? this.settings.wake.scenarios : this.normalizeScenarios(),
              }, { stale: true, source: 'learn', kind: recordKind, scenario: scenarioId })
            } catch { /* ignore */ }
          }
          return
        }
        if (!res || res.ok !== true) {
          this._showLearnError(new Error((res && res.message) || '这句还没有学会，请再试一次。'), recordKind, scenarioId)
          return
        }
        this._applyLearnPersonal(res)
        this.learning = this._newLearning()
        this.learning.message = String(res.message || (recordKind === 'negative' ? '已记下这条反例。' : '已学会这句叫法。'))
        this.learning.messageType = 'ok'
        this.learning.lastKind = recordKind
        this.learning.lastScenario = scenarioId
        this.setCalBusy(false)
        this.renderMain()
        this.focusLater(this._learningFocusSelector(recordKind, scenarioId))
        this.hooks.toast?.(this.learning.message, 2800)
        this.hooks.announce?.(this.learning.message)
        try { this.hooks.onWakePersonalChange?.(this.settings.wake, { stale: false, source: 'learn', kind: recordKind, scenario: scenarioId }) } catch { /* ignore */ }
      } catch (error) {
        if (seq !== this._learnSeq || !this.isOpen) return
        this._showLearnError(error, recordKind, scenarioId)
      }
    }

    stopLearnRecording() {
      if (this.learning.phase !== 'recording' || !this.learning.recorder || this.learning.stopping) return
      const kind = this.learning.kind
      const scenario = this.learning.scenario
      this.learning.stopping = true
      const btn = this._q('#btn-learn-stop')
      const cancelBtn = this._q('#btn-learn-cancel')
      if (btn) { btn.disabled = true; btn.textContent = '正在整理录音…' }
      if (cancelBtn) cancelBtn.disabled = true
      try {
        if (typeof this.learning.recorder.stop === 'function') this.learning.recorder.stop()
      } catch (error) {
        this._showLearnError(error, kind, scenario)
      }
    }

    cancelLearnRecording() {
      if (!this.learnBusy || this.learning.phase !== 'recording') return
      const kind = this.learning.kind
      const scenario = this.learning.scenario
      const recorder = this.learning.recorder
      this._learnSeq += 1
      if (recorder) { try { recorder.cancel?.('已取消这条录音。') } catch { /* ignore */ } }
      this.learning = this._newLearning()
      this.setCalBusy(false)
      this.renderMain()
      this.focusLater(this._learningFocusSelector(kind, scenario))
      this.hooks.announce?.('已取消这条录音。')
    }

    async setAutoCollect(enabled) {
      if (!this.settings || !this.isOpen || this.learnBusy || this.learning.optionsBusy) return
      const wake = this.settings.wake
      const previous = !!wake.personal.autoCollect
      const next = !!enabled
      if (next === previous) return
      this.learning.optionsBusy = true
      this.learning.optionsError = ''
      this.learning.optionsMessage = ''
      const checkbox = this._q('#wake-auto-collect')
      if (checkbox) { checkbox.checked = next; checkbox.disabled = true }
      try {
        const res = await ptr(this.bridge.call('kwsSetPersonalOptions', { autoCollect: next }))
        if (!this.isOpen || !this.settings) return
        if (res && res.personal) wake.personal = this.normalizePersonal(res.personal)
        else wake.personal.autoCollect = next
        this.learning.optionsBusy = false
        this.learning.optionsError = ''
        this.learning.optionsMessage = next
          ? '已开启：日常叫醒并接着说指令时，会在本机继续学习你的叫法。'
          : '已关闭：日常叫醒时不再继续学习。'
        this.renderMain()
        this.focusLater('#wake-auto-collect')
        this.hooks.announce?.(this.learning.optionsMessage)
        try { this.hooks.onWakePersonalChange?.(this.settings.wake, { source: 'autoCollect' }) } catch { /* ignore */ }
      } catch (error) {
        if (!this.isOpen || !this.settings) return
        wake.personal.autoCollect = previous
        this.learning.optionsBusy = false
        this.learning.optionsError = cleanError(error, '这个开关暂时没能更改，请稍后再试。')
        this.learning.optionsMessage = ''
        this.renderMain()
        this.focusLater('#wake-auto-collect')
        this.hooks.toast?.(this.learning.optionsError, 3200)
        this.hooks.announce?.(this.learning.optionsError)
      }
    }

    openResetConfirm() {
      if (this.learnBusy || this.learning.resetBusy || this.learning.resetConfirm) return
      const personal = this.settings && this.settings.wake.personal
      if (!personal || (personal.positives + personal.negatives === 0)) return
      this.learning.resetConfirm = true
      this.renderMain()
      this.focusLater('#btn-wake-reset-confirm')
    }

    cancelResetConfirm() {
      if (this.learning.resetBusy) return
      this.learning.resetConfirm = false
      this.renderMain()
      this.focusLater('#btn-wake-reset')
    }

    async confirmResetPersonal() {
      if (!this.settings || !this.isOpen || this.learnBusy || this.learning.resetBusy) return
      const seq = ++this._learnSeq
      this.learning.resetBusy = true
      this.learning.error = ''
      this.renderMain()
      this.focusLater('#btn-wake-reset-confirm')
      try {
        const res = await ptr(this.bridge.call('kwsResetPersonal', {}))
        const stale = seq !== this._learnSeq || !this.isOpen
        if (stale) {
          if (res && res.ok === true && res.wake) {
            try { this.hooks.onWakePersonalChange?.(res.wake, { stale: true, source: 'reset' }) } catch { /* ignore */ }
          }
          return
        }
        if (!res || res.ok !== true) throw new Error((res && res.message) || '清空没有成功，请稍后再试。')
        if (res.wake) this.settings.wake = this.normalizeWake(res.wake)
        else if (res.personal) {
          this.settings.wake.personal = this.normalizePersonal(res.personal)
          const base = this.settings.wake.profileThreshold != null ? this.settings.wake.profileThreshold : this.settings.wake.threshold
          this.settings.wake.effectiveThreshold = base
        }
        this.learning.resetBusy = false
        this.learning.resetConfirm = false
        this.learning.message = '已清空学过的声音。Siri 会重新从默认唤醒方式开始；朗读设置和短语动作没有改动。'
        this.learning.messageType = 'ok'
        this.learning.error = ''
        this.renderMain()
        this.focusLater('#btn-learn-normal')
        this.hooks.toast?.(this.learning.message, 3200)
        this.hooks.announce?.(this.learning.message)
        try { this.hooks.onWakePersonalChange?.(this.settings.wake, { stale: false, source: 'reset' }) } catch { /* ignore */ }
      } catch (error) {
        if (seq !== this._learnSeq || !this.isOpen) return
        this.learning.resetBusy = false
        this.learning.resetConfirm = false
        this.learning.error = cleanError(error, '清空没有成功，请稍后再试。')
        this.learning.message = ''
        this.learning.messageType = 'error'
        this.renderMain()
        this.focusLater('#btn-wake-reset')
        this.hooks.toast?.(this.learning.error, 3200)
        this.hooks.announce?.(this.learning.error)
      }
    }

    // ------------------------------------------------------------------ local voice history actions
    _historyBusy() {
      return !!(this.history.saving || this.history.clearing || this.history.opening)
    }

    _historyUsable() {
      const h = this.settings && this.settings.voiceHistory
      return !!(h && h.available !== false)
    }

    async setVoiceHistoryEnabled(enabled) {
      const h = this.settings && this.settings.voiceHistory
      if (!h || h.available === false || !this.isOpen || this.learnBusy || this._historyBusy()) return
      const previous = !!h.enabled
      const next = !!enabled
      if (next === previous) return
      const seq = ++this._historySeq
      // Optimistic checkbox while saving; rollback below restores the saved value.
      h.enabled = next
      this.history.saving = true
      this.history.error = ''
      this.history.message = ''
      this.history.messageType = ''
      this.history.clearConfirm = false
      this.renderMain({ focus: '#voice-history-enabled' })
      try {
        const res = await ptr(this.bridge.call('setVoiceHistoryEnabled', { enabled: next }))
        if (seq !== this._historySeq || !this.isOpen || !this.settings) return
        if (!res || res.ok !== true) throw new Error((res && res.message) || '语音历史开关没能保存，请稍后再试。')
        this.settings.voiceHistory = res.voiceHistory && typeof res.voiceHistory === 'object'
          ? this.normalizeVoiceHistory({ ...h, ...res.voiceHistory })
          : { ...h, enabled: next, available: true }
        this.history.saving = false
        this.history.error = ''
        this.history.message = next
          ? '已开启：之后会继续在本机保存语音历史。'
          : '已关闭：之后不再保存新的语音历史；已经保存的文件还保留着，可随时清空。'
        this.history.messageType = 'ok'
        this.renderMain({ focus: '#voice-history-enabled' })
        this.hooks.announce?.(this.history.message)
      } catch (error) {
        if (seq !== this._historySeq || !this.isOpen || !this.settings) return
        h.enabled = previous
        this.settings.voiceHistory = h
        const message = cleanError(error, '语音历史开关没能保存，请稍后再试。')
        this.history.saving = false
        this.history.error = message
        this.history.message = ''
        this.history.messageType = 'error'
        this.renderMain({ focus: '#voice-history-enabled' })
        this.hooks.toast?.(message, 3200)
        this.hooks.announce?.(message)
      }
    }

    openHistoryClearConfirm() {
      const h = this.settings && this.settings.voiceHistory
      if (!h || h.available === false || !this.isOpen || this.learnBusy || this._historyBusy() || this.history.clearConfirm) return
      if (h.interactions + h.learning === 0) return
      this.history.clearConfirm = true
      this.history.error = ''
      this.history.message = ''
      this.history.messageType = ''
      this.renderMain({ focus: '#btn-history-clear-confirm' })
    }

    cancelHistoryClearConfirm() {
      if (!this.history.clearConfirm || this.history.clearing) return
      this.history.clearConfirm = false
      this.renderMain({ focus: '#btn-history-clear' })
    }

    async confirmClearVoiceHistory() {
      const h = this.settings && this.settings.voiceHistory
      if (!h || h.available === false || !this.isOpen || this.learnBusy || !this.history.clearConfirm || this.history.clearing || this.history.saving || this.history.opening) return
      const seq = ++this._historySeq
      this.history.clearing = true
      this.history.error = ''
      this.history.message = ''
      this.history.messageType = ''
      this.renderMain({ focus: '#btn-history-clear-confirm' })
      try {
        const res = await ptr(this.bridge.call('clearVoiceHistory', {}))
        if (seq !== this._historySeq || !this.isOpen || !this.settings) return
        if (!res || res.ok !== true) throw new Error((res && res.message) || '语音历史没有清空成功，请稍后再试。')
        const nextInfo = res.voiceHistory && typeof res.voiceHistory === 'object'
          ? this.normalizeVoiceHistory({ ...h, interactions: 0, learning: 0, entries: 0, bytes: 0, ...res.voiceHistory })
          : { ...h, interactions: 0, learning: 0, entries: 0, bytes: 0 }
        // Clearing never changes the save switch. Trust an explicit backend value,
        // otherwise preserve the value the user already had.
        nextInfo.enabled = res.voiceHistory && typeof res.voiceHistory.enabled === 'boolean' ? res.voiceHistory.enabled : !!h.enabled
        this.settings.voiceHistory = nextInfo
        this.history.clearing = false
        this.history.clearConfirm = false
        this.history.message = `已清空保存的语音历史。保存开关保持${nextInfo.enabled ? '开启' : '关闭'}；学过的声音特征和朗读、短语设置没有改动。`
        this.history.messageType = 'ok'
        this.renderMain({ focus: '#btn-history-open' })
        this.hooks.toast?.('已清空保存的语音历史。', 2800)
        this.hooks.announce?.(this.history.message)
      } catch (error) {
        if (seq !== this._historySeq || !this.isOpen || !this.settings) return
        const message = cleanError(error, '语音历史没有清空成功，请稍后再试。')
        this.history.clearing = false
        this.history.clearConfirm = true
        this.history.error = message
        this.history.message = ''
        this.history.messageType = 'error'
        this.renderMain({ focus: '#btn-history-clear-confirm' })
        this.hooks.toast?.(message, 3200)
        this.hooks.announce?.(message)
      }
    }

    async openVoiceHistoryFolder() {
      const h = this.settings && this.settings.voiceHistory
      if (!h || h.available === false || !this.isOpen || this.learnBusy || this._historyBusy()) return
      const seq = ++this._historySeq
      this.history.opening = true
      this.history.error = ''
      this.history.message = ''
      this.history.messageType = ''
      this.history.clearConfirm = false
      this.renderMain({ focus: '#btn-history-open' })
      try {
        const res = await ptr(this.bridge.call('openVoiceHistoryFolder', {}))
        if (seq !== this._historySeq || !this.isOpen || !this.settings) return
        if (!res || res.ok !== true) throw new Error((res && res.message) || '没能打开语音历史文件夹，请稍后再试。')
        if (typeof res.dir === 'string' && res.dir) this.settings.voiceHistory.dir = res.dir
        this.history.opening = false
        this.history.error = ''
        this.history.message = '已打开语音历史文件夹。'
        this.history.messageType = 'ok'
        this.renderMain({ focus: '#btn-history-open' })
        this.hooks.announce?.(this.history.message)
      } catch (error) {
        if (seq !== this._historySeq || !this.isOpen || !this.settings) return
        const message = cleanError(error, '没能打开语音历史文件夹，请稍后再试。')
        this.history.opening = false
        this.history.error = message
        this.history.message = ''
        this.history.messageType = 'error'
        this.renderMain({ focus: '#btn-history-open' })
        this.hooks.toast?.(message, 3200)
        this.hooks.announce?.(message)
      }
    }

    // ------------------------------------------------------------------ fixed phrase draft/save
    isPhrasesDirty() {
      if (!this.phrasesDraft || !this.savedPhrases) return false
      const draft = clonePhraseValues(this.phrasesDraft)
      for (const id of PHRASE_ACTION_IDS) {
        const saved = this.savedPhrases[id] || []
        const current = draft[id] || []
        if (saved.length !== current.length) return true
        for (let i = 0; i < saved.length; i++) if (saved[i] !== current[i]) return true
      }
      return false
    }

    _setPhraseErrorDom(actionId, message) {
      const el = this._q('#phrase-error-' + actionId)
      if (el) { el.textContent = message || ''; el.hidden = !message }
      const input = this._q('#phrase-input-' + actionId)
      if (input) input.setAttribute('aria-invalid', message ? 'true' : 'false')
    }

    _phraseAction(actionId) {
      return this.phrasesDraft ? this.phrasesDraft.actions.find((a) => a.id === actionId) || null : null
    }

    _validatePhraseInput(actionId, raw) {
      const action = this._phraseAction(actionId)
      if (!action) return { error: '找不到这个短语动作。' }
      const text = String(raw == null ? '' : raw).trim()
      const length = Array.from(text).length
      if (!length) return { error: '短语不能为空。' }
      if (length > MAX_PHRASE_CHARS) return { error: `每条短语最多 ${MAX_PHRASE_CHARS} 个字。` }
      const key = phraseKey(text)
      if (!key) return { error: '短语里至少要有可识别的文字。' }
      if (action.phrases.some((p) => phraseKey(p) === key)) return { error: '这个动作里已经有一句相同的短语了。' }
      if (action.phrases.length >= MAX_PHRASES_PER_ACTION) return { error: `这个动作最多添加 ${MAX_PHRASES_PER_ACTION} 条短语。` }
      const other = this.phrasesDraft.actions.find((a) => a.id !== actionId && a.phrases.some((p) => phraseKey(p) === key))
      if (other) return { error: `这句短语已经在「${other.label}」里了，请只保留一个。` }
      const total = this.phrasesDraft.actions.reduce((n, a) => n + a.phrases.length, 0)
      if (total >= 60) return { error: '全部动作合计最多添加 60 条短语，请先删减一些。' }
      return { text }
    }

    _submitPhraseInput(actionId) {
      if (!this.phrasesDraft || this.phrasesSaving || this.learnBusy) return
      const action = this._phraseAction(actionId)
      if (!action) return
      const inputEl = this._q('#phrase-input-' + actionId)
      const raw = inputEl ? inputEl.value : (this.phraseInputs[actionId] || '')
      this.phraseInputs[actionId] = raw
      this._hideLeaveGuard()
      const result = this._validatePhraseInput(actionId, raw)
      if (result.error) {
        this.phraseErrors[actionId] = result.error
        this._setPhraseErrorDom(actionId, result.error)
        this.focusLater('#phrase-input-' + actionId)
        return
      }
      action.phrases.push(result.text)
      this.phrasesDraft.values = clonePhraseValues(this.phrasesDraft)
      this.phraseInputs[actionId] = ''
      this.phraseErrors[actionId] = ''
      this.phrasesFeedback = null
      this.renderMain()
      this.focusLater('#phrase-input-' + actionId)
      this.hooks.announce?.(`已添加短语：${result.text}`)
    }

    _removePhrase(actionId, index) {
      if (!this.phrasesDraft || this.phrasesSaving || this.learnBusy) return
      const action = this._phraseAction(actionId)
      if (!action || !Number.isInteger(index) || index < 0 || index >= action.phrases.length) return
      this._hideLeaveGuard()
      const [removed] = action.phrases.splice(index, 1)
      this.phrasesDraft.values = clonePhraseValues(this.phrasesDraft)
      this.phraseErrors[actionId] = ''
      this.phrasesFeedback = null
      this.renderMain()
      this.focusLater('#phrase-input-' + actionId)
      this.hooks.announce?.(`已删除短语：${removed}`)
    }

    restorePhraseDefaults(actionId) {
      if (!this.phrasesDraft || this.phrasesSaving || this.learnBusy) return
      const action = this._phraseAction(actionId)
      if (!action) return
      this._hideLeaveGuard()
      action.phrases = action.defaults.slice()
      this.phrasesDraft.values = clonePhraseValues(this.phrasesDraft)
      this.phraseInputs[actionId] = ''
      this.phraseErrors[actionId] = ''
      this.phrasesFeedback = { type: 'neutral', text: `已填入「${action.label}」的默认短语，尚未保存。` }
      this.renderMain()
      this.focusLater('#btn-phrase-add-' + actionId)
    }

    restoreAllPhraseDefaults() {
      if (!this.phrasesDraft || this.phrasesSaving || this.learnBusy) return
      this._hideLeaveGuard()
      for (const action of this.phrasesDraft.actions) {
        action.phrases = action.defaults.slice()
        this.phraseInputs[action.id] = ''
        this.phraseErrors[action.id] = ''
      }
      this.phrasesDraft.values = clonePhraseValues(this.phrasesDraft)
      this.phrasesFeedback = { type: 'neutral', text: '已填入三个动作的默认短语，尚未保存。' }
      this.renderMain()
      this.focusLater('#btn-phrases-save')
    }

    _phrasesFallbackFromDraft(values) {
      const actions = (this.settings && this.settings.phrases ? this.settings.phrases.actions : []).map((action) => ({
        ...action, defaults: action.defaults.slice(), phrases: (values[action.id] || []).slice(),
      }))
      return this.normalizePhrases({ values, actions })
    }

    async savePhrases() {
      if (!this.phrasesDraft || !this.settings || this.phrasesSaving || this.learnBusy || !this.isOpen) return
      // Friendly behavior: text typed into an input is implicitly added on save.
      for (const action of this.phrasesDraft.actions) {
        const inputEl = this._q('#phrase-input-' + action.id)
        const raw = inputEl ? inputEl.value : (this.phraseInputs[action.id] || '')
        this.phraseInputs[action.id] = raw
        if (!raw.trim()) continue
        const result = this._validatePhraseInput(action.id, raw)
        if (result.error) {
          this.phraseErrors[action.id] = result.error
          this.renderMain()
          this.focusLater('#phrase-input-' + action.id)
          return
        }
        action.phrases.push(result.text)
        this.phraseInputs[action.id] = ''
      }
      this.phrasesDraft.values = clonePhraseValues(this.phrasesDraft)
      this.phraseErrors = {}
      this._hideLeaveGuard()
      this.phrasesSaving = true
      this.phrasesFeedback = null
      const saveBtn = this._q('#btn-phrases-save')
      const allBtn = this._q('#btn-phrases-defaults-all')
      if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '保存中…' }
      if (allBtn) allBtn.disabled = true
      const fbEl = this._q('#phrases-feedback')
      if (fbEl) { fbEl.textContent = ''; fbEl.className = 'tts-feedback'; fbEl.setAttribute('role', 'status') }
      const payload = { values: clonePhraseValues(this.phrasesDraft) }
      try {
        const res = await ptr(this.bridge.call('setPhraseActions', payload))
        if (!this.isOpen) return
        if (!res || res.ok !== true) throw new Error((res && res.message) || '短语没有保存成功，请稍后再试。')
        const next = res.phrases ? this.normalizePhrases(res.phrases) : this._phrasesFallbackFromDraft(payload.values)
        this.settings.phrases = next
        this.savedPhrases = clonePhraseValues(next)
        this.phrasesDraft = this._clonePhrases(next)
        this.phraseInputs = {}
        this.phraseErrors = {}
        this.phrasesSaving = false
        this.phrasesFeedback = { type: 'ok', text: res.message || '已保存' }
        this.renderMain({ focus: '#btn-phrases-save' })
        this.hooks.announce?.('短语动作已保存。')
      } catch (error) {
        if (!this.isOpen) return
        this.phrasesSaving = false
        this.phrasesFeedback = { type: 'error', text: cleanError(error, '短语没有保存成功，请稍后再试。') }
        const sBtn = this._q('#btn-phrases-save')
        const aBtn = this._q('#btn-phrases-defaults-all')
        if (sBtn) { sBtn.disabled = false; sBtn.textContent = '保存短语' }
        if (aBtn) aBtn.disabled = false
        const fb = this._q('#phrases-feedback')
        if (fb) {
          fb.textContent = this.phrasesFeedback.text
          fb.className = 'tts-feedback is-error'
          fb.setAttribute('role', 'alert')
        }
        const dirtyEl = this._q('#phrases-dirty')
        if (dirtyEl) dirtyEl.hidden = !this.isPhrasesDirty()
        this.focusLater('#btn-phrases-save')
        this.hooks.toast?.(this.phrasesFeedback.text, 3200)
        this.hooks.announce?.(this.phrasesFeedback.text)
      }
    }

    // ------------------------------------------------------------------ close / diagnostics
    close() {
      this._loadSeq += 1
      this._previewSeq += 1
      this._learnSeq += 1
      this._historySeq += 1
      this._clearTimers()
      this._hideLeaveGuard()
      const recorder = this.learning.recorder
      if (recorder) { try { recorder.cancel?.('设置面板已关闭，录音已取消。') } catch { /* ignore */ } }
      this.setCalBusy(false)
      this.learning = this._newLearning()
      this.stopPreview({ quiet: true })
      this.previewError = ''
      this.previewLoading = false
      this.previewActive = false
      this.previewAudioStarting = false
      this.ttsSaving = false
      this.ttsFeedback = null
      this.phrasesSaving = false
      this.phrasesFeedback = null
      this.phrasesDraft = null
      this.savedPhrases = null
      this.phraseInputs = {}
      this.phraseErrors = {}
      this.history = this._newHistoryState()
      this.loading = false
      this.loadError = ''
      this.view = 'idle'
      this.settings = null
      this.savedTts = null
      this.draft = null
      this.defaults = null
      this.isOpen = false
      if (this.layer) {
        this.layer.inert = true
        this.layer.setAttribute('aria-hidden', 'true')
      }
      if (this.body) this.body.innerHTML = ''
    }

    _clearTimers() {
      if (this._focusTimer) { clearTimeout(this._focusTimer); this._focusTimer = 0 }
    }

    diag() {
      const s = this.settings
      const copyValues = (v) => (v ? Object.fromEntries(Object.entries(v).map(([k, list]) => [k, Array.isArray(list) ? list.slice() : []])) : null)
      return {
        open: this.isOpen,
        view: this.view,
        loading: this.loading,
        loadError: this.loadError,
        savedTts: this.savedTts ? { ...this.savedTts } : null,
        draft: this.draft ? { ...this.draft } : null,
        dirty: this.isTtsDirty(),
        ttsSaving: this.ttsSaving,
        ttsFeedback: this.ttsFeedback ? { ...this.ttsFeedback } : null,
        wake: s && s.wake ? {
          engine: s.wake.engine, model: s.wake.model, threshold: s.wake.threshold, effectiveThreshold: s.wake.effectiveThreshold,
          profileThreshold: s.wake.profileThreshold,
          variantSet: s.wake.variantSet, variantLabel: s.wake.variantLabel, keywordsCount: s.wake.keywordsCount,
          updatedAt: s.wake.updatedAt, rounds: s.wake.rounds, stats: s.wake.stats ? { ...s.wake.stats } : null,
          ready: s.wake.ready, state: s.wake.state,
          scenarios: s.wake.scenarios.map((sc) => ({ ...sc })),
          personal: s.wake.personal ? {
            ...s.wake.personal,
            scenariosCovered: s.wake.personal.scenariosCovered.slice(),
            samples: s.wake.personal.samples.map((sm) => ({ ...sm })),
          } : null,
        } : null,
        voiceCounts: s ? { edge: s.tts.voices.edge.length, local: s.tts.voices.local.length } : null,
        learning: {
          phase: this.learning.phase, kind: this.learning.kind, scenario: this.learning.scenario,
          busy: this.learnBusy, error: this.learning.error || '', message: this.learning.message || '',
          messageType: this.learning.messageType || '', stopping: !!this.learning.stopping,
          recorderActive: !!this.learning.recorder, lastKind: this.learning.lastKind || null, lastScenario: this.learning.lastScenario || null,
          optionsBusy: !!this.learning.optionsBusy, optionsError: this.learning.optionsError || '', optionsMessage: this.learning.optionsMessage || '',
          resetConfirm: !!this.learning.resetConfirm, resetBusy: !!this.learning.resetBusy,
        },
        phrases: {
          draft: clonePhraseValues(this.phrasesDraft),
          saved: copyValues(this.savedPhrases),
          dirty: this.isPhrasesDirty(), saving: this.phrasesSaving,
          feedback: this.phrasesFeedback ? { ...this.phrasesFeedback } : null,
          errors: { ...this.phraseErrors }, inputs: { ...this.phraseInputs },
        },
        voiceHistory: s && s.voiceHistory ? { ...s.voiceHistory } : null,
        history: {
          saving: !!this.history.saving, clearing: !!this.history.clearing, opening: !!this.history.opening,
          clearConfirm: !!this.history.clearConfirm,
          error: this.history.error || '', message: this.history.message || '', messageType: this.history.messageType || '',
        },
        leaveGuard: !!this.leaveGuard,
        preview: { loading: this.previewLoading, active: this.previewActive, starting: this.previewAudioStarting, error: this.previewError },
        activeElement: document.activeElement ? (document.activeElement.id || document.activeElement.tagName) : '',
        focusInside: !!(this.panel && this.panel.contains(document.activeElement)),
      }
    }
  }

  function createSettingsUI(options) { return new SettingsUI(options) }

  const api = { SettingsUI, createSettingsUI, DEFAULT_PREVIEW_TEXT, FALLBACK_TTS }
  if (typeof window !== 'undefined') window.SiriSettingsUI = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
