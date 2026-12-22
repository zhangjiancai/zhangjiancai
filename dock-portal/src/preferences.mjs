import { TOOL_IDS } from './catalog.mjs';

export class PreferenceError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PreferenceError';
    this.status = 400;
  }
}

const ALLOWED_FIELDS = new Set(['displayName', 'theme', 'accent', 'density', 'reduceMotion', 'pinned', 'refreshSeconds']);
const THEMES = new Set(['auto', 'dark', 'light']);
const ACCENTS = new Set(['amber', 'jade', 'sky']);
const DENSITIES = new Set(['comfortable', 'compact']);

export function validatePreferencePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new PreferenceError('偏好设置格式不正确。');
  const values = {};
  const keys = Object.keys(patch);
  if (keys.length === 0) throw new PreferenceError('没有提供要保存的偏好设置。');
  for (const key of keys) {
    if (!ALLOWED_FIELDS.has(key)) throw new PreferenceError(`不支持的偏好字段：${key}`);
    const value = patch[key];
    if (key === 'displayName') {
      if (typeof value !== 'string') throw new PreferenceError('称呼必须是文字。');
      const trimmed = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
      if (trimmed.length < 1) throw new PreferenceError('称呼不能为空。');
      if (trimmed.length > 20) throw new PreferenceError('称呼最多 20 个字符。');
      values.displayName = trimmed;
    } else if (key === 'theme') {
      if (!THEMES.has(value)) throw new PreferenceError('不支持的主题选项。');
      values.theme = value;
    } else if (key === 'accent') {
      if (!ACCENTS.has(value)) throw new PreferenceError('不支持的强调色选项。');
      values.accent = value;
    } else if (key === 'density') {
      if (!DENSITIES.has(value)) throw new PreferenceError('不支持的密度选项。');
      values.density = value;
    } else if (key === 'reduceMotion') {
      if (typeof value !== 'boolean') throw new PreferenceError('减少动效必须是布尔值。');
      values.reduceMotion = value;
    } else if (key === 'pinned') {
      if (!Array.isArray(value)) throw new PreferenceError('固定工具列表格式不正确。');
      const list = [];
      for (const item of value) {
        if (typeof item !== 'string' || !TOOL_IDS.includes(item)) throw new PreferenceError('固定列表里包含未知工具。');
        if (!list.includes(item)) list.push(item);
      }
      values.pinned = TOOL_IDS.filter((id) => list.includes(id));
    } else if (key === 'refreshSeconds') {
      if (!Number.isInteger(value) || value < 0 || value > 300) throw new PreferenceError('自动刷新间隔必须是 0–300 秒的整数（0 表示仅手动刷新）。');
      values.refreshSeconds = value;
    }
  }
  return values;
}
