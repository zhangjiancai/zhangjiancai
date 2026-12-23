/* icons.js — 内联 SVG 线性图标，避免额外请求和图标字体。 */

const P = {
  moon: '<path d="M20.2 14.4A8.4 8.4 0 0 1 9.6 3.8 8.5 8.5 0 1 0 20.2 14.4Z"/>',
  report: '<path d="M5 3.8h10.5L19 7.3v12.9H5z"/><path d="M15.2 3.8v3.7H19M8.4 11h7.2M8.4 14.4h7.2M8.4 17.8h4.5"/>',
  history: '<path d="M3.8 12a8.2 8.2 0 1 0 2.4-5.8L3.8 8.5"/><path d="M3.8 4.2v4.3h4.3M12 7.8V12l2.9 1.8"/>',
  sliders: '<path d="M4 7h8M16 7h4M4 17h4M12 17h8"/><circle cx="14" cy="7" r="2.1"/><circle cx="10" cy="17" r="2.1"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.6V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.6 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  download: '<path d="M12 3.8v11.4M7.6 11l4.4 4.4 4.4-4.4M4.5 20.2h15"/>',
  play: '<path d="M8 5.3 19 12 8 18.7Z"/>',
  pause: '<path d="M8.5 5v14M15.5 5v14"/>',
  stop: '<rect x="6.2" y="6.2" width="11.6" height="11.6" rx="2.2"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.8 11.4a6.2 6.2 0 0 0 12.4 0M12 17.6V21M8.8 21h6.4"/>',
  thermometer: '<path d="M10 14.2V5a2 2 0 1 1 4 0v9.2a4 4 0 1 1-4 0Z"/><path d="M12 8v7"/>',
  droplet: '<path d="M12 3.4s6 6.2 6 10.1a6 6 0 1 1-12 0C6 9.6 12 3.4 12 3.4Z"/>',
  wind: '<path d="M3.8 8h10.4a2.7 2.7 0 1 0-2.6-3.4M3.8 12h15.4a2.8 2.8 0 1 1-2.7 3.5M3.8 16h7.4a2.4 2.4 0 1 1-2.3 3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.4v2M12 19.6v2M4.8 4.8l1.4 1.4M17.8 17.8l1.4 1.4M2.4 12h2M19.6 12h2M4.8 19.2l1.4-1.4M17.8 6.2l1.4-1.4"/>',
  noise: '<path d="M4 10v4M8 6.5v11M12 8.6v6.8M16 4.8v14.4M20 9v6"/>',
  wave: '<path d="M2.8 12h2.8l2-6.2 3.1 12.4L14 5.8l2.1 10.4 1.8-4.2h3.3"/>',
  clock: '<circle cx="12" cy="12" r="8.4"/><path d="M12 7.4V12l3 1.8"/>',
  bed: '<path d="M3.5 18.5v-13M3.5 15h17v3.5M8 15V9.8h5.5A3.5 3.5 0 0 1 17 13.3V15"/><circle cx="6.5" cy="11.5" r="1.4"/>',
  wake: '<path d="M4 16.5h16M7 16.5v-3.4h10v3.4M12 4v3M6.3 5.5l1.6 1.6M17.7 5.5l-1.6 1.6"/><path d="M8.8 10.2c1-1.1 2.1-1.1 3.2 0 1.1-1.1 2.2-1.1 3.2 0"/>',
  heart: '<path d="M20.4 5.9a5 5 0 0 0-7.1 0L12 7.2l-1.3-1.3a5 5 0 1 0-7.1 7.1L12 21l8.4-8a5 5 0 0 0 0-7.1Z"/>',
  sparkle: '<path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7Z"/><path d="M19 16.5 19.8 19l2.5.8-2.5.8L19 23l-.8-2.4-2.5-.8 2.5-.8Z"/>',
  arrow: '<path d="M5 12h13M13 6.8 18.2 12 13 17.2"/>',
  chevron: '<path d="m9 5.5 6.5 6.5L9 18.5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  expand: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
  collapse: '<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/>',
  trash: '<path d="M4.8 7.2h14.4M9.3 7.2V4.8h5.4v2.4M6.8 7.2l.8 12h9l.8-12M10 10.8v5.2M14 10.8v5.2"/>',
  info: '<circle cx="12" cy="12" r="8.6"/><path d="M12 10.8v5.4M12 7.8v.2"/>',
  shield: '<path d="M12 3.2 19 6v5.4c0 4.5-3 7.7-7 9.4-4-1.7-7-4.9-7-9.4V6Z"/><path d="m8.8 12 2.2 2.2 4.2-4.3"/>',
  battery: '<rect x="3" y="7.5" width="16" height="9" rx="2.2"/><path d="M21 10.5v3M6.2 10.4v3.2"/>',
  calendar: '<rect x="3.8" y="5.2" width="16.4" height="15" rx="2.4"/><path d="M3.8 9.4h16.4M8.2 3.2v4M15.8 3.2v4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="m4.5 12.5 5 5 10-11"/>',
  cloud: '<path d="M7 18.2h10.2a3.8 3.8 0 0 0 .4-7.6A5.8 5.8 0 0 0 6.4 9.7 4.3 4.3 0 0 0 7 18.2Z"/>',
  pin: '<path d="M12 21s6.4-5.5 6.4-10.5a6.4 6.4 0 1 0-12.8 0C5.6 15.5 12 21 12 21Z"/><circle cx="12" cy="10.2" r="2.3"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.7L20 8.6M20 3.8v4.8h-4.8"/>',
  volume: '<path d="M4 9.2h3.2L12 5v14l-4.8-4.2H4zM16 8.2a5 5 0 0 1 0 7.6M18.6 5.6a8.6 8.6 0 0 1 0 12.8"/>',
  lock: '<rect x="5" y="10" width="14" height="10.4" rx="2.2"/><path d="M8 10V7.6a4 4 0 0 1 8 0V10"/>',
  phone: '<rect x="7" y="2.8" width="10" height="18.4" rx="2.4"/><path d="M10.6 5.4h2.8M11 18.2h2"/>',
  coffee: '<path d="M4.5 8.5h12v6.2a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5zM16.5 9.5h1.8a2.6 2.6 0 0 1 0 5.2h-1.8M7.5 5.2c0-1 1-1.2 1-2.2M11 5.2c0-1 1-1.2 1-2.2"/>',
  pauseCircle: '<circle cx="12" cy="12" r="8.6"/><path d="M9.8 9v6M14.2 9v6"/>',
  spark: '<path d="m12 2.8 2 6.2 6.2 2-6.2 2-2 6.2-2-6.2-6.2-2 6.2-2Z"/>',
  send: '<path d="M21 3 10.5 13.5M21 3l-6.4 18-4.1-7.5L3 9.4Z"/>'
};

export function icon(name, className = '') {
  const body = P[name] || P.moon;
  return `<span class="icon ${className}" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${body}</svg></span>`;
}

export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    if (el.dataset.iconDone) return;
    el.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">${P[el.dataset.icon] || P.moon}</svg>`;
    el.dataset.iconDone = '1';
  });
}
