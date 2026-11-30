(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const res = await window.launcher.updates.check({ force: true });
  await wait(800);
  window.__TEST = {
    ok: res.ok,
    checked: res.checked,
    updates: (res.updates || []).map((u) => ({ repo: u.repo, current: u.current, latest: u.latest, reason: u.reason })),
    summary: res.summary,
    chipVisible: !document.getElementById('update-chip').hidden,
    chipText: document.getElementById('update-chip').textContent.trim(),
  };
})();
