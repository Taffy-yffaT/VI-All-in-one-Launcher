(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const res = await window.launcher.updates.check({ force: true });
  await wait(900);
  const chip = document.getElementById('update-chip');
  window.__TEST = {
    ok: res.ok,
    updates: (res.updates || []).map((u) => u.repo + ' ' + u.current + ' -> ' + u.latest),
    chipHidden: chip.hidden,
    chipText: chip.textContent.replace(/\s+/g, ' ').trim(),
    chipRect: (() => { const r = chip.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) }; })(),
  };
})();
