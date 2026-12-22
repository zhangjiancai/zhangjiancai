import assert from 'node:assert/strict';
import test from 'node:test';

const { createEnergyReader, parsePowerResults, ENERGY_DEVICES } = await import('../src/energy.mjs');

function fakeReading(device) {
  const n = device.id === 'bed' ? 236 : device.id === 'main' ? 59 : 2;
  const on = device.id !== 'ac';
  return {
    id: device.id,
    did: device.did,
    name: device.name,
    shortName: device.shortName,
    on,
    stateLabel: on ? '已通电' : '空调关',
    powerW: n,
    energyKwh: device.id === 'ac' ? null : 1.23,
    deviceUpdatedAt: 1797693745000,
  };
}

function clock(start = 100000) {
  const c = { t: start };
  c.now = () => c.t;
  return c;
}

test('parsePowerResults extracts W, kWh and switch state from the MIoT results', () => {
  const payload = {
    ok: true,
    results: [
      { did: '2027486693', siid: 2, piid: 1, status: 'ok', value: true, updateTime: 1797693745 },
      { did: '2027486693', siid: 11, piid: 1, status: 'ok', value: 123, updateTime: 1797693745 },
      { did: '2027486693', siid: 11, piid: 2, status: 'ok', value: 236.4, updateTime: 1797693746 },
    ],
  };
  const reading = parsePowerResults(payload, ENERGY_DEVICES[0]);
  assert.equal(reading.id, 'bed');
  assert.equal(reading.stateLabel, '已通电');
  assert.equal(reading.on, true);
  assert.equal(reading.powerW, 236.4);
  assert.equal(reading.energyKwh, 1.23);
  assert.equal(reading.deviceUpdatedAt, 1797693746000);
  assert.throws(() => parsePowerResults({ ok: false, error: { message: 'offline' } }), /offline/);
  assert.throws(() => parsePowerResults({ ok: true, results: [] }), /读数不完整/);
});

test('parsePowerResults handles 空调插座 with its 5.1 power key and 空调开/关 label', () => {
  const payload = {
    ok: true,
    results: [
      { did: '976908065', siid: 2, piid: 1, status: 'ok', value: false, updateTime: 1797694358 },
      { did: '976908065', siid: 5, piid: 1, status: 'ok', value: 2, updateTime: 1797694358 },
    ],
  };
  const ac = parsePowerResults(payload, ENERGY_DEVICES[2]);
  assert.equal(ac.id, 'ac');
  assert.equal(ac.on, false);
  assert.equal(ac.stateLabel, '空调关');
  assert.equal(ac.powerW, 2);
  assert.equal(ac.energyKwh, null);
  assert.equal(ac.deviceUpdatedAt, 1797694358000);
  assert.throws(() => parsePowerResults({ ok: true, results: [payload.results[0]] }, ENERGY_DEVICES[2]), /缺少 5.1/);
});

test('energy reader sums 床 + 3主 + 空调插座 and caches the result for cacheMs', async () => {
  const c = clock();
  let calls = 0;
  const reader = createEnergyReader({
    now: c.now,
    cacheMs: 8000,
    readDevice: async (device) => { calls += 1; return fakeReading(device); },
  });
  const first = await reader.snapshot();
  assert.equal(first.ok, true);
  assert.equal(first.totalPowerW, 297);
  assert.deepEqual(first.devices.map((d) => d.powerW), [236, 59, 2]);
  assert.equal(calls, 3);
  c.t += 7999;
  assert.equal((await reader.snapshot()).totalPowerW, 297);
  assert.equal(calls, 3, 'within TTL should not call cloud again');
  c.t += 1;
  await reader.snapshot();
  assert.equal(calls, 6, 'expired cache refreshes all three devices');
  await reader.snapshot({ force: true });
  assert.equal(calls, 9, 'force refresh bypasses the cache');
});

test('concurrent callers share one in-flight refresh', async () => {
  let calls = 0;
  const reader = createEnergyReader({
    readDevice: async (device) => {
      calls += 1;
      await new Promise((resolve) => setImmediate(resolve));
      return fakeReading(device);
    },
  });
  const values = await Promise.all([reader.snapshot(), reader.snapshot(), reader.snapshot()]);
  assert.equal(calls, 3);
  assert.ok(values.every((v) => v.totalPowerW === 297));
});

test('a partial failure does not report a misleading total', async () => {
  const reader = createEnergyReader({
    readDevice: async (device) => {
      if (device.id === 'main') throw new Error('米家云读取超时');
      return fakeReading(device);
    },
  });
  const value = await reader.snapshot();
  assert.equal(value.ok, false);
  assert.equal(value.partial, true);
  assert.equal(value.totalPowerW, null);
  assert.equal(value.devices[0].powerW, 236);
  assert.equal(value.devices[1].error, '米家云读取超时');
  assert.equal(value.devices[2].powerW, 2);
  assert.match(value.error, /3主/);
});

test('when both fail after a good reading, the last values are kept but flagged stale', async () => {
  const c = clock();
  let fail = false;
  const reader = createEnergyReader({
    now: c.now,
    cacheMs: 8000,
    readDevice: async (device) => {
      if (fail) throw new Error('米家云读取失败');
      return fakeReading(device);
    },
  });
  const good = await reader.snapshot();
  assert.equal(good.ok, true);
  c.t += 9000;
  fail = true;
  const stale = await reader.snapshot();
  assert.equal(stale.ok, false);
  assert.equal(stale.stale, true);
  assert.equal(stale.totalPowerW, 297);
  assert.deepEqual(stale.devices.map((d) => d.powerW), [236, 59, 2]);
  assert.match(stale.error, /床.*3主.*空调插座/);
});

test('all failures with no cache return an explicit error shape', async () => {
  const reader = createEnergyReader({
    readDevice: async () => { throw new Error('米家云读取失败'); },
  });
  const value = await reader.snapshot();
  assert.equal(value.ok, false);
  assert.equal(value.partial, false);
  assert.equal(value.totalPowerW, null);
  assert.equal(value.devices.length, 3);
  assert.ok(value.devices.every((d) => d.error));
});
