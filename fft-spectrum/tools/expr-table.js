(async () => {
  const a = window.__app, $ = id => document.getElementById(id), errs = [];
  window.addEventListener('error', e => errs.push(e.message));
  a.warmup(200);
  const wrap = $('peakWrap'), card = wrap.closest('.card');
  const firstTr = document.querySelector('#peakBody tr');
  const heights = [], asideH = [];
  let sameNode = true;
  for (let i = 0; i < 60; i++) {
    a.warmup(1);
    heights.push(+(card.getBoundingClientRect().height.toFixed(1)));
    asideH.push(document.querySelector('aside').scrollHeight);
    if (document.querySelector('#peakBody tr') !== firstTr) sameNode = false;
  }
  const count = () => { let v = 0; document.querySelectorAll('#peakBody tr').forEach(tr => { if (tr.style.display !== 'none') v++; }); return v; };
  const rowsNow = count();
  const text = [...document.querySelectorAll('#peakBody tr')].filter(t => t.style.display !== 'none')
    .map(t => t.innerText.replace(/[\s]+/g, ' ').trim()).join(' | ');
  // 放宽门限制造更多行，再缩小容器，验证滚动与滚动位置保持
  $('rngDyn').value = '110'; $('rngDyn').oninput();
  $('rngSens').value = '3'; $('rngSens').oninput();
  a.warmup(120);
  const rowsMany = count();
  wrap.style.height = '120px';
  a.warmup(20);
  wrap.scrollTop = 48;
  const before = wrap.scrollTop;
  a.warmup(40);
  const after = wrap.scrollTop;
  const stillSame = document.querySelector('#peakBody tr') === firstTr;
  const overflowOk = getComputedStyle(wrap).overflowY === 'auto' && wrap.scrollHeight > wrap.clientHeight;
  const scrollInfo = { clientH: wrap.clientHeight, scrollH: wrap.scrollHeight, before, after, overflowOk };
  wrap.style.height = '';
  $('rngDyn').value = '60'; $('rngDyn').oninput();
  $('rngSens').value = '8'; $('rngSens').oninput();
  a.warmup(150);
  return JSON.stringify({
    uniqCardHeights: [...new Set(heights)], samples: heights.length,
    uniqAsideHeights: [...new Set(asideH)],
    sameNode: stillSame, rowsNow, rowsMany, scrollInfo,
    text: text.slice(0, 240), finalRows: count(),
    self: (() => { const s = a.selfTest(); return s.passed + '/' + (s.passed + s.failed); })(),
    errs
  });
})()