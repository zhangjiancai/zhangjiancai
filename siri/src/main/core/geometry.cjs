'use strict'

const COLLAPSED = Object.freeze({ width: 240, height: 240 })
const EXPANDED = Object.freeze({ width: 520, height: 700 })
const ORB = Object.freeze({ x: 120, y: 120 })

function defaultAnchor(workArea) {
  return {
    x: Math.round(workArea.x + workArea.width - ORB.x),
    y: Math.round(workArea.y + ORB.y),
  }
}

function anchorLimits(workArea) {
  const extraWidth = Math.max(0, EXPANDED.width - ORB.x)
  const extraHeight = Math.max(0, EXPANDED.height - ORB.y)
  const minX = workArea.x + extraWidth
  const maxX = Math.max(minX, workArea.x + workArea.width - ORB.x)
  const minY = workArea.y + ORB.y
  const maxY = Math.max(minY, workArea.y + workArea.height - extraHeight)
  return { minX, maxX, minY, maxY }
}

function clampAnchor(point, workArea) {
  const lim = anchorLimits(workArea)
  return {
    x: Math.round(Math.min(lim.maxX, Math.max(lim.minX, point.x))),
    y: Math.round(Math.min(lim.maxY, Math.max(lim.minY, point.y))),
  }
}

function boundsFor(targetAnchor, expanded) {
  const dims = expanded ? EXPANDED : COLLAPSED
  return {
    x: Math.round(targetAnchor.x - (dims.width - ORB.x)),
    y: Math.round(targetAnchor.y - ORB.y),
    width: dims.width,
    height: dims.height,
  }
}

/** Orb centre just above the Start button; the transparent window may hang off-screen. */
function startMenuBounds(display) {
  const b = display.bounds
  const wa = display.workArea
  return {
    x: Math.round(wa.x + 52 - ORB.x),
    y: Math.round(b.y + b.height - 64 - ORB.y),
    ...COLLAPSED,
  }
}

function cubicBezier(p1x, p1y, p2x, p2y) {
  const sampleX = s => 3 * (1 - s) ** 2 * s * p1x + 3 * (1 - s) * s ** 2 * p2x + s ** 3
  const sampleY = s => 3 * (1 - s) ** 2 * s * p1y + 3 * (1 - s) * s ** 2 * p2y + s ** 3
  return (t) => {
    if (t <= 0) return 0
    if (t >= 1) return 1
    let lo = 0
    let hi = 1
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2
      if (sampleX(mid) < t) lo = mid
      else hi = mid
    }
    return sampleY((lo + hi) / 2)
  }
}

const flightEase = cubicBezier(0.16, 0.74, 0.2, 1)

function projectFlight(from, to, progress, bow = 38) {
  const e = flightEase(Math.min(1, Math.max(0, progress)))
  return {
    x: Math.round(from.x + (to.x - from.x) * e),
    y: Math.round(from.y + (to.y - from.y) * e - Math.sin(Math.PI * e) * bow),
    width: from.width,
    height: from.height,
  }
}

function normalizeRegions(payload) {
  const list = []
  const push = (region) => {
    if (!region || typeof region !== 'object') return
    if (region.type === 'circle' || ('r' in region && 'cx' in region)) {
      const cx = Number(region.cx), cy = Number(region.cy), r = Number(region.r)
      if ([cx, cy, r].every(Number.isFinite) && r > 0) list.push({ type: 'circle', cx, cy, r })
    } else {
      const x = Number(region.x), y = Number(region.y)
      const w = Number(region.w ?? region.width), h = Number(region.h ?? region.height)
      if ([x, y, w, h].every(Number.isFinite) && w > 0 && h > 0) list.push({ type: 'rect', x, y, w, h })
    }
  }
  if (Array.isArray(payload?.regions)) for (const region of payload.regions) push(region)
  if (payload?.orb) push({ type: 'circle', cx: payload.orb.cx ?? payload.orb.x, cy: payload.orb.cy ?? payload.orb.y, r: payload.orb.r ?? payload.orb.radius ?? 98 })
  if (payload?.panel) push({ type: 'rect', x: payload.panel.x, y: payload.panel.y, w: payload.panel.w ?? payload.panel.width, h: payload.panel.h ?? payload.panel.height })
  return list
}

/** Regions are in window CSS px. Collapsed state only ever exposes the orb. */
function hitTest(regions, x, y, { width, expanded }) {
  if (expanded) {
    const list = regions && regions.length ? regions : [
      { type: 'circle', cx: width - ORB.x, cy: ORB.y, r: 98 },
      { type: 'rect', x: 24, y: 176, w: 472, h: 512 },
    ]
    for (const region of list) {
      if (region.type === 'circle') {
        if ((x - region.cx) ** 2 + (y - region.cy) ** 2 <= region.r ** 2) return true
      } else if (x >= region.x && y >= region.y && x <= region.x + region.w && y <= region.y + region.h) return true
    }
    return false
  }
  return (x - (width - ORB.x)) ** 2 + (y - ORB.y) ** 2 <= 98 ** 2
}

module.exports = {
  COLLAPSED, EXPANDED, ORB,
  defaultAnchor, anchorLimits, clampAnchor, boundsFor, startMenuBounds,
  flightEase, projectFlight, normalizeRegions, hitTest,
}
