#!/usr/bin/env node
/* background-config.mjs — 不经过浏览器时查看/修改后台守夜的持久设置。
 * node tools/background-config.mjs
 * node tools/background-config.mjs --bedtime 01:00 --wake 08:30
 * node tools/background-config.mjs --enabled off
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BackgroundStore } from './background-store.mjs';

const args = process.argv.slice(2);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function value(name, fallback = '') {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
}
const store = new BackgroundStore({
  dir: path.resolve(value('--data-dir', process.env.MIANSHENG_BACKGROUND_DIR || path.join(root, 'logs', 'background')))
});
store.ensure();
const patch = {};
if (args.includes('--bedtime')) patch.targetBedtime = value('--bedtime');
if (args.includes('--wake')) patch.targetWake = value('--wake');
if (args.includes('--enabled')) patch.enabled = value('--enabled') !== 'off';
if (args.includes('--keep-clips')) patch.keepClips = value('--keep-clips') !== 'off';
const result = Object.keys(patch).length ? store.saveSettings(patch) : store.getSettings();
console.log(JSON.stringify(result, null, 2));
