import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { renderSleepScreen } from '../src/views.js';
import { icon } from '../src/icons.js';

const indexHtml = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('主界面保持克制：顶栏不堆工具，守夜页保留全屏入口', () => {
  assert.doesNotMatch(indexHtml, /data-action="fullscreen"/);
  assert.match(indexHtml, /href="\.\/simple\.css\?v=1\.3\.0"/);
  assert.match(indexHtml, /data-action="about"/);
  assert.doesNotMatch(indexHtml, /class="sky"/);
  const screen = renderSleepScreen({ startedAt: Date.now() });
  assert.match(screen, /data-action="fullscreen"/);
  assert.match(screen, /class="sleep-fs"/);
  assert.match(screen, /aria-label="进入全屏"/);
});

test('全屏图标有展开和收起两种状态', () => {
  const expand = icon('expand');
  const collapse = icon('collapse');
  assert.match(expand, /<svg/);
  assert.match(collapse, /<svg/);
  assert.notEqual(expand, collapse);
  assert.match(expand, /M4 9V4h5/);
  assert.match(collapse, /M9 4v5H4/);
});
