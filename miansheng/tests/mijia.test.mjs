import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePresenceRead } from '../tools/mijia.mjs';

test('人在传感器的光照/有人无人解析', () => {
  const json = {
    ok: true,
    results: [
      { did: '931183684', siid: 2, piid: 5, status: 'ok', value: 32, updateTime: 1794732268 },
      { did: '931183684', siid: 2, piid: 1, status: 'ok', value: 0, updateTime: 1794723974 }
    ]
  };
  const r = parsePresenceRead(json);
  assert.equal(r.lux, 32);
  assert.equal(r.occupied, false);
  assert.equal(r.updatedAt, 1794732268000);
});

test('光照无效时整条记录作废（不让 0 混进环境分）', () => {
  assert.equal(parsePresenceRead({ results: [{ siid: 2, piid: 1, status: 'ok', value: 1 }] }), null);
  assert.equal(parsePresenceRead({ results: [{ siid: 2, piid: 5, status: 'error', value: 0 }] }), null);
  assert.equal(parsePresenceRead({ results: [{ siid: 2, piid: 5, status: 'ok', value: null }] }), null);
  assert.equal(parsePresenceRead(null), null);
});

test('没有有人无人属性也能用（老固件）', () => {
  const r = parsePresenceRead({ results: [{ siid: 2, piid: 5, status: 'ok', value: 0.4, updateTime: 0 }] });
  assert.equal(r.lux, 0.4);
  assert.equal(r.occupied, null);
  assert.ok(r.updatedAt > 0);
});
