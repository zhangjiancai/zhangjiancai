#!/usr/bin/env node
/**
 * Summarise the AutoClick v0 verification rounds in results/*.log.
 *
 * Each line looks like:   <monotonicMs> <Tag> <message>
 * All timestamps come from the same process-wide monotonic clock, so
 * differences between lines are real latencies.
 *
 * Usage: node tools/analyze.mjs [resultsDir]
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] ?? "results";

function num(v) {
  return Number(v);
}
function median(a) {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
function pct(a, p) {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const i = Math.min(s.length - 1, Math.max(0, Math.round((p / 100) * (s.length - 1))));
  return s[i];
}
const f = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "-");

function parseRound(text) {
  const r = {
    fires: [],
    taps: [],
    gestureDone: [],
    hits: [],
    webHits: [],
    touchDowns: [],
    smartFinds: [],
    smartMiss: 0,
    nodeClicks: [],
    svcRefresh: [],
    tgtRefresh: [],
    tapMiss: 0,
    foregroundLost: 0,
    buttons: [],
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m0 = /^([\d.]+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m0) continue;
    const tag = m0[2];
    const msg = m0[3];

    let m;
    if ((m = /^FIRE tag=(\S+) planned=(\d+) fireAt=(\d+) actual=([\d.]+) early=(-?[\d.]+) lead=(\d+)/.exec(msg))) {
      r.fires.push({ tag: m[1], planned: num(m[2]), fireAt: num(m[3]), actual: num(m[4]), early: num(m[5]), lead: num(m[6]) });
    } else if ((m = /^TAP (\S+) x=(\d+) y=(\d+) hold=(\d+) accepted=(\w+) t=([\d.]+)/.exec(msg))) {
      r.taps.push({ tag: m[1], x: num(m[2]), y: num(m[3]), accepted: m[4] === "true", t: num(m[6]) });
    } else if ((m = /^GESTURE_DONE (\S+) t=([\d.]+) dt=([\d.]+)/.exec(msg))) {
      r.gestureDone.push({ tag: m[1], t: num(m[2]), dt: num(m[3]) });
    } else if ((m = /^HIT n=(\d+) kind=(\w+) delta=(-?[\d.]+) t=([\d.]+)/.exec(msg))) {
      r.hits.push({ n: num(m[1]), kind: m[2], delta: num(m[3]), t: num(m[4]) });
    } else if ((m = /^WEB_HIT n=(\d+) kind=(\w+) delta=(-?[\d.]+) t=([\d.]+)/.exec(msg))) {
      r.webHits.push({ kind: m[2], delta: num(m[3]), t: num(m[4]) });
    } else if ((m = /^TOUCH_DOWN t=([\d.]+) x=(\d+) y=(\d+) inside=(\w+) mode=(\d+)/.exec(msg))) {
      r.touchDowns.push({ t: num(m[1]), x: num(m[2]), y: num(m[3]), inside: m[4] === "true" });
    } else if ((m = /^SMART_FIND tag=(\S+) n=(\d+) cost=([\d.]+) bounds=(-?\d+),(-?\d+),(-?\d+),(-?\d+) cls=(\S+) clickable=(\w+) text=(.*)$/.exec(msg))) {
      r.smartFinds.push({
        tag: m[1], n: num(m[2]), cost: num(m[3]),
        bounds: [num(m[4]), num(m[5]), num(m[6]), num(m[7])],
        cls: m[8], clickable: m[9] === "true", text: m[10],
      });
    } else if (/^SMART_MISS/.test(msg)) {
      r.smartMiss++;
    } else if ((m = /^NODE_CLICK tag=(\S+) ok=(\w+)/.exec(msg))) {
      r.nodeClicks.push({ tag: m[1], ok: m[2] === "true" });
    } else if (tag === "AutoclickSvc" && (m = /^REFRESH idx=(\d+) planned=(\d+) actual=([\d.]+) early=(-?[\d.]+)/.exec(msg))) {
      r.svcRefresh.push({ idx: num(m[1]), planned: num(m[2]), actual: num(m[3]), early: num(m[4]) });
    } else if (tag === "AutoclickTarget" && (m = /^REFRESH n=(\d+) t=([\d.]+)/.exec(msg))) {
      r.tgtRefresh.push({ n: num(m[1]), t: num(m[2]) });
    } else if (/^TAP_MISS/.test(msg)) {
      r.tapMiss++;
    } else if (/^FOREGROUND_LOST/.test(msg)) {
      r.foregroundLost++;
    } else if ((m = /^BTN mode=(\d+) text=(\S+) l=(-?\d+) t=(-?\d+) r=(-?\d+) b=(-?\d+) cx=(-?\d+) cy=(-?\d+)/.exec(msg))) {
      r.buttons.push({ mode: num(m[1]), text: m[2], cx: num(m[7]), cy: num(m[8]) });
    }
  }
  return r;
}

const files = readdirSync(dir)
  .filter((n) => n.endsWith(".log"))
  .sort();
if (!files.length) {
  console.error(`no .log files in ${dir}`);
  process.exit(1);
}

const rounds = files.map((name) => ({ name: name.replace(/\.log$/, ""), r: parseRound(readFileSync(join(dir, name), "utf8")) }));

const groups = new Map();
for (const { name, r } of rounds) {
  const g = name.replace(/\d+$/, "");
  if (!groups.has(g)) groups.set(g, []);
  groups.get(g).push({ name, r });
}

console.log("=== per round ===");
for (const { name, r } of rounds) {
  const fire = r.fires[0];
  const hits = [...r.hits, ...r.webHits];
  const inject = [];
  for (const tap of r.taps) {
    const td = r.touchDowns.find((d) => d.t >= tap.t - 1 && d.t < tap.t + 3000);
    if (td) inject.push(td.t - tap.t);
  }
  const deltas = hits.map((h) => h.delta);
  const smartCost = r.smartFinds.map((s) => s.cost);
  const cls = r.smartFinds.length ? r.smartFinds[r.smartFinds.length - 1].cls : "";
  const txt = r.smartFinds.length ? r.smartFinds[r.smartFinds.length - 1].text : "";
  const parts = [
    `fireEarly=${fire ? f(fire.early) : "-"}`,
    `lead=${fire ? fire.lead : "-"}`,
    `delta=[${deltas.map((d) => f(d)).join(",")}]`,
    `inject=[${inject.map((d) => f(d)).join(",")}]`,
    `hitMiss=${r.tapMiss}`,
    `smartMiss=${r.smartMiss}`,
    `smartFind=${r.smartFinds.length}`,
    `smartCost=[${smartCost.map((d) => f(d)).join(",")}]`,
    `nodeClick=${r.nodeClicks.map((n) => (n.ok ? "ok" : "no")).join(",")}`,
    `refreshSvc=${r.svcRefresh.length}`,
    `refreshTgt=${r.tgtRefresh.length}`,
  ];
  if (cls) parts.push(`cls=${cls.split(".").pop()}`);
  if (txt) parts.push(`text=${txt}`);
  console.log(`${name.padEnd(5)} ${parts.join(" ")}`);
}

console.log("\n=== aggregate ===");
for (const [g, list] of [...groups.entries()].sort()) {
  const deltas = [];
  const inject = [];
  const early = [];
  const costs = [];
  let hitRounds = 0;
  let miss = 0;
  let nodeOk = 0;
  let nodeAll = 0;
  let fires = 0;
  for (const { r } of list) {
    const hits = [...r.hits, ...r.webHits];
    if (hits.length) hitRounds++;
    miss += r.tapMiss;
    for (const h of hits) deltas.push(h.delta);
    for (const tap of r.taps) {
      const td = r.touchDowns.find((d) => d.t >= tap.t - 1 && d.t < tap.t + 3000);
      if (td) inject.push(td.t - tap.t);
    }
    for (const x of r.fires) { early.push(x.early); fires++; }
    for (const s of r.smartFinds) costs.push(s.cost);
    for (const n of r.nodeClicks) { nodeAll++; if (n.ok) nodeOk++; }
  }
  const bits = [
    `rounds=${list.length}`,
    `hitRounds=${hitRounds}`,
    `tapMiss=${miss}`,
    `deltaP50=${f(median(deltas))}`,
    `deltaP90=${f(pct(deltas, 90))}`,
    `deltaMin=${f(Math.min(...deltas))}`,
    `deltaMax=${f(Math.max(...deltas))}`,
  ];
  if (inject.length) bits.push(`injectP50=${f(median(inject))}`, `injectMax=${f(Math.max(...inject))}`);
  if (early.length) bits.push(`fireEarlyP50=${f(median(early))}`, `fireEarlyMax=${f(Math.max(...early))}`);
  if (costs.length) bits.push(`smartCostP50=${f(median(costs))}`, `smartCostMax=${f(Math.max(...costs))}`);
  if (nodeAll) bits.push(`nodeClickOk=${nodeOk}/${nodeAll}`);
  console.log(`${g.padEnd(3)} ${bits.join(" ")}`);
}
