(async () => {
  const a = window.__app, $ = id => document.getElementById(id);
  a.warmup(200);
  $('rngDyn').value = '110'; $('rngDyn').oninput();
  $('rngSens').value = '3'; $('rngSens').oninput();
  a.warmup(120);
  const wrap = $('peakWrap'); wrap.style.height = '120px'; a.warmup(10);
  const thead = document.querySelector('#peakBody').previousElementSibling;
  const th0 = thead.querySelector('th');
  wrap.scrollTop = 0;
  const topAt0 = +th0.getBoundingClientRect().top.toFixed(1);
  wrap.scrollTop = 60;
  const topAt60 = +th0.getBoundingClientRect().top.toFixed(1);
  const wr = +wrap.getBoundingClientRect().top.toFixed(1);
  const sticky = getComputedStyle(th0).position;
  // 表头始终可见、且列对齐
  const cellX = document.querySelector('#peakBody tr td:nth-child(2)').getBoundingClientRect().left;
  const headX = thead.querySelectorAll('th')[1].getBoundingClientRect().left;
  wrap.style.height = ''; a.warmup(20);
  const s = a.selfTest();
  return JSON.stringify({ sticky, wrapTop: wr, thTopScroll0: topAt0, thTopScroll60: topAt60,
    stuckOk: Math.abs(topAt60 - wr) < 2 && Math.abs(topAt0 - wr) < 2,
    colAligned: Math.abs(cellX - headX) < 1,
    self: s.passed + '/' + (s.passed + s.failed) });
})()