// Apply the cached appearance before first paint to avoid a bright flash on light themes.
(function () {
  try {
    var raw = localStorage.getItem('dock-look');
    var look = raw ? JSON.parse(raw) : {};
    var theme = look.theme === 'light' || look.theme === 'dark' ? look.theme : 'dark';
    if (look.theme === 'auto') {
      theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    var root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.accent = ['amber', 'jade', 'sky'].indexOf(look.accent) >= 0 ? look.accent : 'amber';
    root.dataset.density = look.density === 'compact' ? 'compact' : 'comfortable';
    root.dataset.motion = look.reduceMotion ? 'reduce' : 'full';
  } catch (error) {
    document.documentElement.dataset.theme = 'dark';
    document.documentElement.dataset.accent = 'amber';
  }
})();
