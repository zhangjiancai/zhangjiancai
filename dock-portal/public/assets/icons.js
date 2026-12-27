// Hand-drawn, dependency-free SVG icon set for DOCK.
const ICONS = {
  sparkles: '<path d="M12 3.5c.5 3.8 2.2 5.6 6 6-3.8.5-5.5 2.2-6 6-.5-3.8-2.2-5.5-6-6 3.8-.4 5.5-2.2 6-6Z"/><path d="M19 15c.2 1.8 1.2 2.8 3 3-1.8.2-2.8 1.2-3 3-.2-1.8-1.2-2.8-3-3 1.8-.2 2.8-1.2 3-3Z"/><path d="M5 16c.2 1.3.9 2 2.2 2.2C6 18.4 5.2 19.1 5 20.4 4.8 19.1 4 18.4 2.8 18.2 4 18 4.8 17.3 5 16Z"/>',
  clock: '<circle cx="12" cy="12" r="8.6"/><path d="M12 7.2v5.1l3.3 2"/>',
  moon: '<path d="M20.2 14.2A8.6 8.6 0 1 1 9.8 3.8a6.8 6.8 0 0 0 10.4 10.4Z"/><path d="M17.5 4.3v2.2M16.4 5.4h2.2"/>',
  waveform: '<path d="M3 12h2l2-6 3 12 3-16 3 15 2-5h3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.8v2.1M12 19.1v2.1M4.5 4.5l1.5 1.5M18 18l1.5 1.5M2.8 12h2.1M19.1 12h2.1M4.5 19.5 6 18M18 6l1.5-1.5"/>',
  cast: '<rect x="3" y="5" width="18" height="13" rx="2.5"/><path d="M8 21h8M12 18v3"/><path d="M8.5 11.2a4.6 4.6 0 0 1 7 0M10.7 13.5a2 2 0 0 1 2.6 0M12 15.5h.01"/>',
  message: '<path d="M4.2 6.6A2.6 2.6 0 0 1 6.8 4h10.4a2.6 2.6 0 0 1 2.6 2.6v6.8a2.6 2.6 0 0 1-2.6 2.6H10l-4.6 3.7V16h-.6a2.6 2.6 0 0 1-.6-.1Z"/><path d="M8 8.5h8M8 12h5"/>',
  refresh: '<path d="M20 7.5V3.8l-2.9 2.7A8.4 8.4 0 1 0 20.3 14"/><path d="M20 3.8h-3.8"/>',
  overview: '<rect x="3" y="3" width="7.5" height="8" rx="2"/><rect x="13.5" y="3" width="7.5" height="5" rx="2"/><rect x="3" y="14" width="7.5" height="7" rx="2"/><rect x="13.5" y="11" width="7.5" height="10" rx="2"/>',
  tools: '<rect x="3" y="3" width="7.5" height="7.5" rx="2"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="2"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="2"/><path d="M17.25 13.5v7.5M13.5 17.25h7.5"/>',
  services: '<path d="M3 12h4l2.2-5.2L12 18l2.5-9 2 3h4.5"/><circle cx="12" cy="12" r="9.5" opacity=".25"/>',
  settings: '<path d="M4 7h8M16 7h4M4 17h4M12 17h8M4 12h2M10 12h10"/><circle cx="14" cy="7" r="2"/><circle cx="10" cy="17" r="2"/><circle cx="8" cy="12" r="2"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.8 4.8"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  chevronRight: '<path d="m9 5 7 7-7 7"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  arrowRight: '<path d="M4 12h15M13 6l6 6-6 6"/>',
  arrowUpRight: '<path d="M7 17 17 7M8 7h9v9"/>',
  arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  star: '<path fill="currentColor" stroke="none" d="m12 3.1 2.75 5.57 6.15.9-4.45 4.33 1.05 6.12L12 17.13l-5.5 2.89L7.55 13.9 3.1 9.57l6.15-.9L12 3.1Z"/>',
  starOutline: '<path d="m12 3.4 2.65 5.37 5.92.86-4.28 4.18 1.01 5.9L12 16.93l-5.3 2.78 1.01-5.9-4.28-4.18 5.92-.86L12 3.4Z"/>',
  logout: '<path d="M9.5 4.5H6.8A2.3 2.3 0 0 0 4.5 6.8v10.4a2.3 2.3 0 0 0 2.3 2.3h2.7M10 12h10M16 8l4 4-4 4"/>',
  play: '<path fill="currentColor" stroke="none" d="M8 5.4v13.2c0 .8.9 1.3 1.6.8l9.5-6.6c.6-.4.6-1.2 0-1.6L9.6 4.6C8.9 4.1 8 4.6 8 5.4Z"/>',
  power: '<path d="M12 3v8"/><path d="M6.3 6.8a8 8 0 1 0 11.4 0"/>',
  rotate: '<path d="M4 5.5v4.8h4.8"/><path d="M4.9 10.3A8.2 8.2 0 1 1 7 18.1"/>',
  copy: '<rect x="8.5" y="8.5" width="11.5" height="12" rx="2.2"/><path d="M15.5 8.5V6.4A2.4 2.4 0 0 0 13.1 4H6.4A2.4 2.4 0 0 0 4 6.4v8.2a2.4 2.4 0 0 0 2.4 2.4h2.1"/>',
  check: '<path d="m5 12.5 4.4 4.3L19 6.8"/>',
  alertCircle: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.2M12 16.4h.01"/>',
  alertTriangle: '<path d="M10.3 4.2 2.9 17a2 2 0 0 0 1.7 3h14.8a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4.5M12 16.8h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.6h.01"/>',
  wifi: '<path d="M3.5 9.5a12.5 12.5 0 0 1 17 0M6.8 13a7.8 7.8 0 0 1 10.4 0M10 16.2a2.9 2.9 0 0 1 4 0"/><circle cx="12" cy="19.2" r=".8" fill="currentColor" stroke="none"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3.5 12h17M12 3c2.3 2.3 3.5 5.4 3.5 9s-1.2 6.7-3.5 9c-2.3-2.3-3.5-5.4-3.5-9S9.7 5.3 12 3Z"/>',
  cpu: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/><path d="M10 10h4v4h-4zM9 2.8V5M15 2.8V5M9 19v2.2M15 19v2.2M2.8 9H5M2.8 15H5M19 9h2.2M19 15h2.2"/>',
  memory: '<rect x="3" y="7" width="18" height="10" rx="2.2"/><path d="M7 10.2v3.6M11 10.2v3.6M15 10.2v3.6M19 10.2v3.6M6 17v2.5M10 17v2.5M14 17v2.5M18 17v2.5"/>',
  hardDrive: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3 13h18M7 16h.01M11 16h.01"/>',
  battery: '<rect x="2.5" y="7.5" width="17" height="9" rx="2.2"/><path d="M22 10.5v3"/><path fill="currentColor" stroke="none" d="M5.5 10h7v4h-7z"/>',
  monitor: '<rect x="3" y="4" width="18" height="12.5" rx="2.3"/><path d="M8.5 20.5h7M12 16.5v4"/>',
  shield: '<path d="M12 3 5 5.8v5.4c0 4.4 2.8 7.8 7 9.8 4.2-2 7-5.4 7-9.8V5.8L12 3Z"/><path d="m8.8 11.9 2.2 2.2 4.2-4.4"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5v2.3"/>',
  external: '<path d="M13.5 5H19v5.5M19 5l-8.3 8.3"/><path d="M10 6H6.5A2.5 2.5 0 0 0 4 8.5v9A2.5 2.5 0 0 0 6.5 20h9a2.5 2.5 0 0 0 2.5-2.5V14"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h5M11 16.5h5"/>',
  spark: '<path d="M12 2.8 14 9l6.2 2-6.2 2-2 6.2-2-6.2L3.8 11 10 9l2-6.2Z"/>',
  save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
  sliders: '<path d="M4 7h8M16 7h4M4 17h4M12 17h8M4 12h2M10 12h10"/><circle cx="14" cy="7" r="2"/><circle cx="10" cy="17" r="2"/><circle cx="8" cy="12" r="2"/>',
  calendarClock: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M7.5 3v4M16.5 3v4M3 10h18"/><circle cx="12" cy="15" r="3"/><path d="M12 13.3V15l1.3.9"/>',
  fan: '<circle cx="12" cy="12" r="2.2"/><path d="M12 9.8c0-4.1.9-6.8 3-6.8 2.3 0 2.6 3.2-.6 5.7M14.2 12c4.1 0 6.8.9 6.8 3 0 2.3-3.2 2.6-5.7-.6M9.8 12c0 4.1-.9 6.8-3 6.8-2.3 0-2.6-3.2.6-5.7"/>',
  bolt: '<path d="M13.2 2.8 5.5 13h5.7l-1.1 8.2L18.5 10h-6l.7-7.2Z"/>',
  lingxi: '<circle cx="12" cy="12" r="2.7"/><path d="M3.2 9.7c2.6-1.6 6.4.2 8.8 4 2.4 3.8 6.2 5.6 8.8 4"/><path d="M3.2 14.3c2.6 1.6 6.4-.2 8.8-4 2.4-3.8 6.2-5.6 8.8-4"/><path d="M18.4 3.2v2.4M17.2 4.4h2.4"/>',
};

export function icon(name, size = 20, className = '') {
  const body = ICONS[name] || ICONS.info;
  return `<svg class="icon ${className}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

export function brandMark(size = 24) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false"><circle cx="16" cy="12.5" r="6.2" stroke="currentColor" stroke-width="2.2"/><path d="M5.5 22.4c2.8-1.9 4.7 1.9 7.2 0s4.4 1.9 7 0 4.4 1.9 6.8 0" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M11.3 22V11.2M20.7 22V11.2" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`;
}
