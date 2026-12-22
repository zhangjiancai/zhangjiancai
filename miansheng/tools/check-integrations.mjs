/* 一键检查本地桥：node tools/check-integrations.mjs [baseUrl] */
const base = (process.argv[2] || 'http://127.0.0.1:8778').replace(/\/$/, '');
const get = async (p) => {
  const r = await fetch(base + p, { signal: AbortSignal.timeout(70000) });
  return { status: r.status, body: await r.json() };
};
const out = { ok: false, at: new Date().toISOString() };
try {
  out.integrations = (await get('/api/integrations')).body;
  out.mijia = (await get('/api/mijia/environment')).body;
  out.watch = (await get('/api/watch/latest?days=7')).body;
  const s = out.mijia?.sensor;
  const l = out.mijia?.light;
  const w = out.watch?.latest;
  console.log(JSON.stringify({
    ok: !!(s || w),
    mijia: s ? { name: s.name, room: s.room, temperatureC: s.temperatureC, humidity: s.humidity, battery: s.battery, updatedAt: s.updatedAt, ageSec: s.ageSec } : { ok: out.mijia?.ok, error: out.mijia?.error },
    light: l
      ? { name: l.name, model: l.model, room: l.room, lux: l.lux, occupied: l.occupied, ageSec: l.ageSec }
      : { ok: out.mijia?.ok, error: out.mijia?.lightError || out.mijia?.error || '没有人在传感器（光照）' },
    watch: w ? { day: w.day, bedtime: w.bedtime, wakeUp: w.wakeUp, durationMin: w.durationMin, stages: w.stages, avgHr: w.avgHr, avgSpo2: w.avgSpo2 } : { ok: out.watch?.ok, error: out.watch?.error },
    raw: { integrations: out.integrations?.ok, watchCount: out.watch?.count }
  }, null, 2));
  process.exit(s && w ? 0 : 1);
} catch (err) {
  console.error('integration check failed:', err.message);
  process.exit(2);
}
