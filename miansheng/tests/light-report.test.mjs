import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDemoReport } from '../src/demo.js';
import { renderReport } from '../src/views.js';

test('报告里写明睡前光照来自人在传感器', () => {
  const report = buildDemoReport();
  report.environment = report.environment || {};
  report.environment.source = {
    ...(report.environment.source || {}),
    light: { provider: 'mijia', name: '小米人在传感器Pro', room: 'Living room', updatedAt: Date.now() }
  };
  const html = renderReport(report);
  assert.match(html, /小米人在传感器Pro/);
  assert.match(html, /睡前光照/);
  assert.match(html, /最低值/);
});

test('没有光照来源时不硬塞这段话', () => {
  const report = buildDemoReport();
  const html = renderReport(report);
  assert.doesNotMatch(html, /来自 小米人在传感器Pro/);
});
