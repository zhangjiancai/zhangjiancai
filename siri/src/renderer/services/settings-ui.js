// Siri 2.4 · Settings UI (classic script, no build step).
// One overlay inside the veil, rendered from ordered section components so future
// settings can be added with registerSection()/new cards without rewriting the shell.
// Sections: 语音唤醒 (KWS calibration wizard) + 朗读驱动 (TTS mode/voice/rate/pitch/volume,
// preview/save/defaults). All backend access goes through the injected bridge contract.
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
    threshold: 0.15, variantSet: 'base', variantLabel: '标准 18 个发音', keywordsCount: 18,
    updatedAt: null, rounds: 0, stats: null, defaultThreshold: 0.15, ready: false, state: 'unknown',
    variantSets: [{ id: 'base', label: '标准 18 个发音' }, { id: 'prefix_sir', label: '18 个发音 + sir 前缀' }],
  })
  const TTS_SCALAR_KEYS = ['mode', 'edgeVoice', 'localVoice', 'rate', 'pitchHz', 'volume']
  const POSITIVE_MAX_MS = 14000
  const NEGATIVE_MAX_MS = 9000
  const MIN_RECORDING_MS = 600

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

  function oneLine(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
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
      this._recordSeq = 0
      this._analyzeSeq = 0
      this._analyzeTimer = 0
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
      this.cal = this._newCal()
      this.registerSection({ id: 'wake', title: '语音唤醒', order: 10, render: () => this.renderWakeSection() })
      this.registerSection({ id: 'tts', title: '朗读驱动', order: 20, render: () => this.renderTtsSection() })
      this._bind()
    }

    _newCal() {
      return { phase: 'idle', busy: false, positive: null, negative: null, result: null, error: '', recorder: null, stopping: false, lastRecordedMs: 0 }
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
      }
    }

    _requestClose() {
      if (typeof this.hooks.onRequestClose === 'function') this.hooks.onRequestClose()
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
      this._recordSeq += 1
      this._analyzeSeq += 1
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
      this.cal = this._newCal()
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
        version: raw.version || '2.4',
        wake: this.normalizeWake(raw.wake),
        tts,
        defaults: { tts: this.extractTtsScalars(defaultTts) },
        raw,
      }
      this.savedTts = this.extractTtsScalars(tts)
      this.draft = { ...this.savedTts }
      this.defaults = { tts: this.extractTtsScalars(defaultTts) }
      this._ensureDraftVoices()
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

    // ------------------------------------------------------------------ wake card
    renderWakeSection() {
      const wake = this.settings.wake
      const calibrated = Number(wake.rounds) > 0 && !!wake.updatedAt
      const defaultThreshold = Number(wake.defaultThreshold ?? 0.15)
      const threshold = Number(wake.threshold ?? defaultThreshold)
      const stats = wake.stats
      const engineLabel = /sherpa-onnx-kws/i.test(wake.engine) ? '专用声学唤醒 · 本地 KWS' : (wake.engine || '本机唤醒')
      const stateReady = wake.ready === true || wake.state === 'ready'
      const stateText = stateReady ? '引擎已就绪' : (wake.state === 'warming' || wake.state === 'starting' ? '引擎正在准备…' : '引擎暂未就绪')
      const updatedText = calibrated ? `最近校准 · ${formatDateTime(wake.updatedAt)}` : `尚未校准 · 使用默认阈值 ${formatNumber(defaultThreshold)}`
      const roundsText = calibrated ? `第 ${wake.rounds} 轮` : '尚未开始'
      const statsText = calibrated && stats
        ? `命中 ${stats.positivesDetected}/${stats.positivesTotal} · 误唤醒 ${stats.negativesFalse} · 评价分 ${formatReward(stats.reward)} · 平均 ${Math.round(stats.avgLatencyMs)} ms`
        : '还没有评估记录：读一遍你的 Siri，让唤醒更贴合你的声音。'
      const buttonLabel = calibrated ? '重新读 Siri' : '开始校准'
      return [
        '<div class="settings-section__head">',
        '  <div>',
        '    <p class="settings-eyebrow">LOCAL ACOUSTIC WAKE</p>',
        '    <h3 id="settings-wake-title">语音唤醒</h3>',
        '    <p class="settings-desc">让 Siri 更熟悉你的发音。跟着向导读 5 遍「Siri」，再说两句普通的话；本机自动逐组试听评估——命中加分、误唤醒扣分，选出合适的阈值与发音集。不是神经网络在线训练；<strong>录音只在本机处理、不上传，也不保存原音频</strong>。</p>',
        '  </div>',
        '</div>',
        '<div class="wake-card" id="wake-status-card">',
        '  <div class="wake-card__top">',
        `    <div><span class="wake-card__engine" id="wake-engine">${escapeHtml(engineLabel)}</span><p class="wake-card__model" id="wake-model">${escapeHtml(wake.model)}</p></div>`,
        `    <span class="wake-state ${stateReady ? 'is-ready' : ''}" id="wake-engine-state"><i aria-hidden="true"></i>${escapeHtml(stateText)}</span>`,
        '  </div>',
        '  <div class="wake-metrics">',
        `    <div class="wake-metric"><span>当前阈值</span><strong id="wake-threshold">${escapeHtml(formatNumber(threshold))}</strong></div>`,
        `    <div class="wake-metric"><span>关键词</span><strong id="wake-keywords-count">${escapeHtml(wake.keywordsCount)} 个发音</strong><small id="wake-variant-label">${escapeHtml(wake.variantLabel)}</small></div>`,
        `    <div class="wake-metric"><span>校准轮次</span><strong id="wake-rounds">${escapeHtml(roundsText)}</strong><small id="wake-updated">${escapeHtml(updatedText)}</small></div>`,
        '  </div>',
        `  <p class="wake-stats" id="wake-stats">${escapeHtml(statsText)}</p>`,
        '</div>',
        '<div class="settings-section__actions">',
        `  <button type="button" class="settings-btn settings-btn--primary" id="btn-calibrate" data-settings-action="calibrate"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-mic"/></svg><span>${escapeHtml(buttonLabel)}</span></button>`,
        '  <span class="settings-hint">校准期间会暂时停止声学监听；完成后关闭设置即可用新配置重新聆听。</span>',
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
      if (!target || !this.draft) return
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
      if (!target || !this.draft) return
      if (target.id === 'tts-mode') {
        const mode = this.modeMeta(target.value)
        this.draft.mode = mode.id
        this._ensureDraftVoices()
        this.stopPreview({ quiet: true })
        this.previewError = ''
        this.ttsFeedback = null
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

    _ttsEdited() {
      // Any draft edit invalidates an in-flight or playing preview; never auto-save.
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
      switch (action) {
        case 'settings-retry': this.retryLoad(); break
        case 'calibrate': this.openCalibration(); break
        case 'pos-start': void this.startRecording('positive'); break
        case 'pos-stop': this.stopRecording(); break
        case 'neg-start': void this.startRecording('negative'); break
        case 'neg-stop': this.stopRecording(); break
        case 'cal-again': this.restartCalibration(); break
        case 'cal-back-main': this.returnToMainFromWizard(); break
        case 'cal-finish': this.finishCalibration(); break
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

    // ------------------------------------------------------------------ calibration wizard
    setCalBusy(active) {
      const next = !!active
      if (this.cal.busy === next) return
      this.cal.busy = next
      try { this.hooks.onCalibrationActiveChange?.(next) } catch { /* ignore */ }
    }

    openCalibration() {
      if (this.view !== 'main' || this.cal.busy) return
      this.stopPreview({ quiet: true })
      this._recordSeq += 1
      this._analyzeSeq += 1
      this._clearAnalyzeTimer()
      this.cal = this._newCal()
      this.cal.phase = 'positive-ready'
      this.view = 'calibrate'
      this.renderCalibration()
      this.focusLater('#btn-cal-pos-start')
    }

    restartCalibration() {
      this._recordSeq += 1
      this._analyzeSeq += 1
      this._clearAnalyzeTimer()
      const wasBusy = this.cal.busy
      if (wasBusy) this.setCalBusy(false)
      this.cal = this._newCal()
      this.cal.phase = 'positive-ready'
      this.view = 'calibrate'
      this.renderCalibration()
      this.focusLater('#btn-cal-pos-start')
    }

    returnToMainFromWizard() {
      this._recordSeq += 1
      this._analyzeSeq += 1
      this._clearAnalyzeTimer()
      const wasBusy = this.cal.busy
      if (wasBusy) this.setCalBusy(false)
      this.cal = this._newCal()
      this.view = 'main'
      this.renderMain({ resetScroll: true })
      this.focusLater('#btn-calibrate')
    }

    finishCalibration() {
      const result = this.cal.result
      const wasBusy = this.cal.busy
      this._recordSeq += 1
      this._analyzeSeq += 1
      this._clearAnalyzeTimer()
      this.cal = this._newCal()
      this.view = 'main'
      this.renderMain({ focus: '#btn-calibrate' })
      void wasBusy; void result
      this.hooks.toast?.('校准完成，现在可以正常喊 Siri 了。关闭设置后会恢复声学监听。', 3600)
      this.hooks.announce?.('校准完成，现在可以正常喊 Siri 了。')
    }

    createRecorder(kind, maxMs) {
      const testHooks = typeof window !== 'undefined' ? window.__siriSettingsTestHooks : null
      if (testHooks && typeof testHooks.createRecorder === 'function') {
        const recorder = testHooks.createRecorder({ mock: this.mock, kind, maxMs })
        if (recorder && typeof recorder.start === 'function') return recorder
      }
      const lib = typeof window !== 'undefined' ? window.SiriMicRecorder : null
      if (!lib) throw new Error('录音组件还没有准备好，请刷新页面后再试。')
      return this.mock ? new lib.MockMicRecorder() : new lib.MicRecorder()
    }

    async startRecording(kind) {
      if (this.cal.busy || !this.isOpen || this.view !== 'calibrate') return
      const expectedPhase = kind === 'positive' ? 'positive-ready' : 'negative-ready'
      if (this.cal.phase !== expectedPhase) return
      this.stopPreview({ quiet: true })
      const maxMs = kind === 'positive' ? POSITIVE_MAX_MS : NEGATIVE_MAX_MS
      let recorder = null
      try {
        recorder = this.createRecorder(kind, maxMs)
      } catch (error) {
        this._showCalError(error)
        return
      }
      const seq = ++this._recordSeq
      this.cal.error = ''
      this.cal.recorder = recorder
      this.cal.stopping = false
      this.cal.phase = kind === 'positive' ? 'positive-recording' : 'negative-recording'
      this.setCalBusy(true)
      this.renderCalibration()
      this.updateCalProgress({ elapsedMs: 0, remainingMs: maxMs, durationMs: maxMs, fraction: 0, level: 0 })
      this.focusLater(kind === 'positive' ? '#btn-cal-pos-stop' : '#btn-cal-neg-stop')
      try {
        const result = await recorder.start({
          maxMs,
          onProgress: (progress) => {
            if (seq !== this._recordSeq || !this.isOpen) return
            const recordingPhase = kind === 'positive' ? 'positive-recording' : 'negative-recording'
            if (this.cal.phase !== recordingPhase) return
            this.updateCalProgress(progress)
          },
        })
        if (seq !== this._recordSeq || !this.isOpen) return
        this.cal.recorder = null
        this.cal.stopping = false
        if (!result || !result.pcm || Number(result.durationMs) < MIN_RECORDING_MS) {
          this._showCalError(new Error(kind === 'positive' ? '录音太短了，请再读一遍，让 Siri 听清 5 遍「Siri」。' : '录音太短了，请至少说完两句普通的话。'))
          return
        }
        this.cal.lastRecordedMs = Number(result.durationMs) || 0
        if (kind === 'positive') {
          this.cal.positive = { pcm: result.pcm, durationMs: Number(result.durationMs) || 0, sampleRate: result.sampleRate || 16000 }
          this.cal.phase = 'negative-ready'
          this.setCalBusy(false)
          this.renderCalibration()
          this.focusLater('#btn-cal-neg-start')
        } else {
          this.cal.negative = { pcm: result.pcm, durationMs: Number(result.durationMs) || 0, sampleRate: result.sampleRate || 16000 }
          this.cal.phase = 'analyzing'
          this.renderCalibration()
          this.focusLater(null)
          void this.runCalibration()
        }
      } catch (error) {
        if (seq !== this._recordSeq) return
        this.cal.recorder = null
        this.cal.stopping = false
        if (!this.isOpen) return
        this._showCalError(error)
      }
    }

    stopRecording() {
      if (!this.cal.recorder || this.cal.stopping) return
      const phase = this.cal.phase
      if (phase !== 'positive-recording' && phase !== 'negative-recording') return
      this.cal.stopping = true
      const btn = this._q('#btn-cal-pos-stop') || this._q('#btn-cal-neg-stop')
      if (btn) { btn.disabled = true; btn.textContent = '正在整理录音…' }
      try { this.cal.recorder.stop() } catch (error) { this._showCalError(error) }
    }

    _showCalError(error) {
      this._clearAnalyzeTimer()
      if (this.cal.recorder) { try { this.cal.recorder.cancel('录音已取消。') } catch { /* ignore */ } }
      this.cal.recorder = null
      this.cal.stopping = false
      this.setCalBusy(false)
      this.cal.phase = 'error'
      this.cal.error = cleanError(error, '这次没能完成校准，请再读一次。')
      this.cal.positive = null
      this.cal.negative = null
      this.view = 'calibrate'
      this.renderCalibration()
      this.focusLater('#btn-cal-again')
    }

    _clearAnalyzeTimer() {
      if (this._analyzeTimer) { clearInterval(this._analyzeTimer); this._analyzeTimer = 0 }
    }

    startAnalyzeTimer(seq) {
      this._clearAnalyzeTimer()
      const started = performance.now()
      this._analyzeTimer = setInterval(() => {
        if (seq !== this._analyzeSeq || !this.isOpen || this.cal.phase !== 'analyzing') return
        const hint = this._q('#cal-analyze-hint')
        if (hint) hint.textContent = `正在本机逐组试听… 已用 ${Math.floor((performance.now() - started) / 1000)} 秒（可能需要 20–40 秒）`
      }, 500)
    }

    _applyWakeProfile(profile, { stale = false } = {}) {
      if (!profile) return
      if (this.settings && this.settings.wake) {
        const w = this.settings.wake
        if (Number.isFinite(Number(profile.threshold))) w.threshold = Number(profile.threshold)
        if (typeof profile.variantSet === 'string') w.variantSet = profile.variantSet
        if (typeof profile.variantLabel === 'string') w.variantLabel = profile.variantLabel
        if (Number.isFinite(Number(profile.keywordsCount))) w.keywordsCount = Number(profile.keywordsCount)
        if (profile.updatedAt) w.updatedAt = profile.updatedAt
        if (Number.isFinite(Number(profile.rounds))) w.rounds = Number(profile.rounds)
        if (profile.stats && typeof profile.stats === 'object') {
          w.stats = {
            positivesDetected: Number(profile.stats.positivesDetected) || 0,
            positivesTotal: Number(profile.stats.positivesTotal) || 0,
            negativesFalse: Number(profile.stats.negativesFalse) || 0,
            negativesTotal: Number(profile.stats.negativesTotal) || 0,
            reward: Number.isFinite(Number(profile.stats.reward)) ? Number(profile.stats.reward) : 0,
            avgLatencyMs: Number.isFinite(Number(profile.stats.avgLatencyMs)) ? Number(profile.stats.avgLatencyMs) : 0,
          }
        }
      }
      try { this.hooks.onProfileApplied?.(profile, { stale: !!stale }) } catch { /* ignore */ }
    }

    async runCalibration() {
      if (!this.cal.positive || !this.cal.negative) return
      const seq = ++this._analyzeSeq
      this.cal.phase = 'analyzing'
      this.cal.result = null
      this.cal.error = ''
      this.setCalBusy(true)
      this.renderCalibration()
      this.focusLater(null)
      this.startAnalyzeTimer(seq)
      try {
        const res = await ptr(this.bridge.call('kwsCalibrate', {
          positivePcm: this.cal.positive.pcm,
          negativePcm: this.cal.negative.pcm,
          sampleRate: 16000,
        }))
        const stale = seq !== this._analyzeSeq || !this.isOpen
        if (!res || !res.profile) throw new Error((res && res.message) || '校准没有返回结果，请再试一次。')
        this._applyWakeProfile(res.profile, { stale })
        if (stale) return
        this._clearAnalyzeTimer()
        this.cal.result = { profile: res.profile, message: res.message || '', evaluation: res.evaluation || null, applied: res.applied !== false }
        this.cal.phase = 'result'
        this.setCalBusy(false)
        this.renderCalibration()
        this.focusLater('#btn-cal-finish')
      } catch (error) {
        const stale = seq !== this._analyzeSeq || !this.isOpen
        if (stale) return
        this._clearAnalyzeTimer()
        this.cal.result = null
        this.cal.phase = 'error'
        this.cal.error = cleanError(error, '校准没有完成，请再读一次。')
        this.cal.positive = null
        this.cal.negative = null
        this.setCalBusy(false)
        this.renderCalibration()
        this.focusLater('#btn-cal-again')
      }
    }

    renderCalibration() {
      if (!this.body) return
      this.view = 'calibrate'
      const cal = this.cal
      const phase = cal.phase
      let html = ''
      if (phase === 'positive-ready') {
        html = [
          '<div class="wizard" id="calibration-wizard" data-cal-step="positive-ready">',
          '  <button type="button" class="settings-back" data-settings-action="cal-back-main" aria-label="返回设置">← 返回设置</button>',
          '  <div class="wizard__steps" aria-label="校准步骤"><span class="is-current">1 读正例</span><i></i><span>2 读普通的话</span><i></i><span>3 自动评估</span></div>',
          '  <p class="settings-eyebrow">STEP 1 / 3 · POSITIVE EXAMPLES</p>',
          '  <h3 id="cal-title">先让 Siri 听听你的声音</h3>',
          '  <p class="cal-desc">请用平时叫它的方式，自然地对着麦克风说 <strong>5 遍「Siri」</strong>，每遍之间停约 1 秒。不用喊得很大声，就像平常一样。</p>',
          '  <ul class="cal-tips"><li>大约 14 秒，最长 15 秒</li><li>每遍「Siri」之间稍作停顿</li><li>录音只留在本机内存，不保存原音频</li></ul>',
          '  <button type="button" class="settings-btn settings-btn--primary wizard__primary" id="btn-cal-pos-start" data-settings-action="pos-start"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-mic"/></svg><span>开始读 Siri</span></button>',
          '</div>',
        ].join('')
      } else if (phase === 'positive-recording') {
        html = [
          '<div class="wizard wizard--recording" id="calibration-wizard" data-cal-step="positive-recording">',
          '  <p class="settings-eyebrow">STEP 1 / 3 · LISTENING</p>',
          '  <h3 id="cal-title">请自然地说 5 遍「Siri」</h3>',
          '  <p class="cal-desc">每遍之间停约 1 秒。读完可以点「读完了」，或等倒计时结束自动完成。</p>',
          '  <div class="cal-progress" id="cal-progress" role="progressbar" aria-label="录音进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="cal-progress__fill" id="cal-progress-fill"></div></div>',
          '  <div class="cal-meter-row"><span class="cal-rec-dot" aria-hidden="true"></span><span id="cal-timer" role="timer">约 14 秒</span><span class="cal-meter-label">音量</span></div>',
          '  <div class="cal-meter" aria-hidden="true"><div class="cal-meter__fill" id="cal-level-fill"></div></div>',
          '  <button type="button" class="settings-btn settings-btn--primary wizard__primary" id="btn-cal-pos-stop" data-settings-action="pos-stop">读完了</button>',
          '</div>',
        ].join('')
      } else if (phase === 'negative-ready') {
        const posSec = cal.positive ? Math.round(cal.positive.durationMs / 100) / 10 : 0
        html = [
          '<div class="wizard" id="calibration-wizard" data-cal-step="negative-ready">',
          '  <button type="button" class="settings-back" data-settings-action="cal-back-main" aria-label="返回设置">← 返回设置</button>',
          '  <div class="wizard__steps" aria-label="校准步骤"><span class="is-done">✓ 读正例</span><i></i><span class="is-current">2 读普通的话</span><i></i><span>3 自动评估</span></div>',
          '  <p class="settings-eyebrow">STEP 2 / 3 · NEGATIVE EXAMPLES</p>',
          '  <h3 id="cal-title">再读两句普通的话</h3>',
          '  <p class="cal-desc">请用平时说话的语气，自然地说两句普通的话，比如「今天天气怎么样？」「打开记事本」。这段时间里<strong>尽量不要说 Siri</strong>，让 Siri 学会分辨什么不是唤醒词。</p>',
          '  <ul class="cal-tips"><li>大约 9 秒，最长 10 秒</li><li>说完可以点「读完了」</li><li>已录好正例 <span id="cal-positive-summary">约 ' + escapeHtml(posSec) + ' 秒</span></li></ul>',
          '  <button type="button" class="settings-btn settings-btn--primary wizard__primary" id="btn-cal-neg-start" data-settings-action="neg-start"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-mic"/></svg><span>开始读普通句子</span></button>',
          '</div>',
        ].join('')
      } else if (phase === 'negative-recording') {
        html = [
          '<div class="wizard wizard--recording" id="calibration-wizard" data-cal-step="negative-recording">',
          '  <p class="settings-eyebrow">STEP 2 / 3 · LISTENING</p>',
          '  <h3 id="cal-title">请说两句普通的话</h3>',
          '  <p class="cal-desc">例如「今天天气怎么样？」「打开记事本」。尽量不要说 Siri；说完可以点「读完了」。</p>',
          '  <div class="cal-progress" id="cal-progress" role="progressbar" aria-label="录音进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="cal-progress__fill" id="cal-progress-fill"></div></div>',
          '  <div class="cal-meter-row"><span class="cal-rec-dot" aria-hidden="true"></span><span id="cal-timer" role="timer">约 9 秒</span><span class="cal-meter-label">音量</span></div>',
          '  <div class="cal-meter" aria-hidden="true"><div class="cal-meter__fill" id="cal-level-fill"></div></div>',
          '  <button type="button" class="settings-btn settings-btn--primary wizard__primary" id="btn-cal-neg-stop" data-settings-action="neg-stop">读完了</button>',
          '</div>',
        ].join('')
      } else if (phase === 'analyzing') {
        html = [
          '<div class="wizard wizard--analyzing" id="calibration-wizard" data-cal-step="analyzing">',
          '  <div class="settings-orbit cal-orbit" aria-hidden="true"><span></span></div>',
          '  <p class="settings-eyebrow">STEP 3 / 3 · AUTO EVALUATION</p>',
          '  <h3 id="cal-title">正在本机逐组试听…</h3>',
          '  <p class="cal-desc" aria-live="polite">Siri 正在把刚才的录音切成语音段，逐组测试不同的阈值与发音集；命中加分、误唤醒扣分。大概需要 20–40 秒，请稍等，不要着急。</p>',
          '  <p class="cal-analyzing__hint" id="cal-analyze-hint" role="status">正在本机逐组试听…</p>',
          '  <div class="cal-pulse" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>',
          '</div>',
        ].join('')
      } else if (phase === 'result') {
        const result = cal.result || {}
        const profile = result.profile || {}
        const stats = profile.stats || {}
        const keywordText = `${profile.keywordsCount ?? '—'} 个${profile.variantLabel ? ' · ' + profile.variantLabel : ''}`
        html = [
          '<div class="wizard cal-result" id="calibration-wizard" data-cal-step="result">',
          '  <p class="settings-eyebrow">CALIBRATION COMPLETE</p>',
          '  <h3 id="cal-title">校准完成</h3>',
          `  <p class="cal-result__message" id="cal-result-message">${escapeHtml(result.message || '校准已完成。')}</p>`,
          '  <div class="cal-result__grid">',
          `    <div><span>新阈值</span><strong id="cal-result-threshold">${escapeHtml(formatNumber(profile.threshold))}</strong></div>`,
          `    <div><span>关键词</span><strong id="cal-result-keywords">${escapeHtml(keywordText)}</strong></div>`,
          `    <div><span>校准轮次</span><strong id="cal-result-rounds">第 ${escapeHtml(profile.rounds ?? '—')} 轮</strong></div>`,
          `    <div><span>命中</span><strong id="cal-result-hits">${escapeHtml(`${stats.positivesDetected ?? '—'} / ${stats.positivesTotal ?? '—'}`)}</strong></div>`,
          `    <div><span>误唤醒</span><strong id="cal-result-false">${escapeHtml(stats.negativesFalse ?? 0)}</strong></div>`,
          `    <div><span>评价分</span><strong id="cal-result-reward">${escapeHtml(formatReward(stats.reward))}</strong></div>`,
          `    <div><span>平均响应</span><strong id="cal-result-latency">${escapeHtml(Number.isFinite(Number(stats.avgLatencyMs)) ? Math.round(Number(stats.avgLatencyMs)) + ' ms' : '—')}</strong></div>`,
          '  </div>',
          '  <p class="cal-result__note" id="cal-result-note">现在可以正常喊 Siri 了。点击「完成」回到设置；关闭设置后会用新配置重新开始聆听。</p>',
          '  <div class="cal-actions">',
          '    <button type="button" class="settings-btn settings-btn--ghost" id="btn-cal-again" data-settings-action="cal-again">再读一次</button>',
          '    <button type="button" class="settings-btn settings-btn--primary" id="btn-cal-finish" data-settings-action="cal-finish">完成</button>',
          '  </div>',
          '</div>',
        ].join('')
      } else if (phase === 'error') {
        html = [
          '<div class="wizard cal-error" id="calibration-wizard" data-cal-step="error">',
          '  <p class="settings-eyebrow">CALIBRATION PAUSED</p>',
          '  <h3 id="cal-title">这次没能完成校准</h3>',
          `  <p class="cal-error__message" id="cal-error-message" role="alert">${escapeHtml(cal.error || '校准没能完成，请再试一次。')}</p>`,
          '  <p class="cal-desc">旧的唤醒设置保持不变。整理一下麦克风或环境，再试一次好吗？</p>',
          '  <div class="cal-actions">',
          '    <button type="button" class="settings-btn settings-btn--primary" id="btn-cal-again" data-settings-action="cal-again">再读一次</button>',
          '    <button type="button" class="settings-btn settings-btn--ghost" id="btn-cal-back" data-settings-action="cal-back-main">返回设置</button>',
          '  </div>',
          '</div>',
        ].join('')
      } else {
        html = '<div class="wizard"><p>校准向导已关闭。</p></div>'
      }
      this.body.innerHTML = html
      this.body.scrollTop = 0
    }

    updateCalProgress(progress) {
      const p = progress || {}
      const fraction = clamp(Number(p.fraction) || 0, 0, 1)
      const bar = this._q('#cal-progress')
      const fill = this._q('#cal-progress-fill')
      const timer = this._q('#cal-timer')
      const meter = this._q('#cal-level-fill')
      if (bar) bar.setAttribute('aria-valuenow', String(Math.round(fraction * 100)))
      if (fill) fill.style.width = `${Math.round(fraction * 100)}%`
      if (timer) {
        const remaining = Math.max(0, Math.round(Number(p.remainingMs) || 0))
        if (fraction >= 1) timer.textContent = '已录满，正在整理…'
        else if (remaining < 1000) timer.textContent = '还剩不到 1 秒'
        else timer.textContent = `还可以读约 ${Math.ceil(remaining / 1000)} 秒`
      }
      if (meter) {
        const level = clamp(Number(p.level) || 0, 0, 1)
        meter.style.width = `${Math.round(level * 100)}%`
        const wrap = meter.parentElement
        if (wrap) wrap.classList.toggle('is-quiet', level < 0.08)
      }
    }

    // ------------------------------------------------------------------ close / diagnostics
    close() {
      this._loadSeq += 1
      this._previewSeq += 1
      this._recordSeq += 1
      this._analyzeSeq += 1
      this._clearTimers()
      if (this.cal.recorder) { try { this.cal.recorder.cancel('设置面板已关闭，录音已取消。') } catch { /* ignore */ } }
      const wasBusy = this.cal.busy
      if (wasBusy) this.setCalBusy(false)
      this.cal = this._newCal()
      this.stopPreview({ quiet: true })
      this.previewError = ''
      this.previewLoading = false
      this.previewActive = false
      this.previewAudioStarting = false
      this.ttsSaving = false
      this.ttsFeedback = null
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
      this._clearAnalyzeTimer()
    }

    diag() {
      const s = this.settings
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
          engine: s.wake.engine, model: s.wake.model, threshold: s.wake.threshold,
          variantSet: s.wake.variantSet, variantLabel: s.wake.variantLabel, keywordsCount: s.wake.keywordsCount,
          updatedAt: s.wake.updatedAt, rounds: s.wake.rounds, stats: s.wake.stats ? { ...s.wake.stats } : null,
          ready: s.wake.ready, state: s.wake.state,
        } : null,
        voiceCounts: s ? { edge: s.tts.voices.edge.length, local: s.tts.voices.local.length } : null,
        calibration: {
          phase: this.cal.phase, busy: this.cal.busy,
          positiveMs: this.cal.positive ? this.cal.positive.durationMs : 0,
          negativeMs: this.cal.negative ? this.cal.negative.durationMs : 0,
          rounds: this.cal.result && this.cal.result.profile ? this.cal.result.profile.rounds : null,
          error: this.cal.error || '',
        },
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
