(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const a = await window.launcher.settings.save({ updates: { intervalMinutes: 15, autoCheck: true } });
  await wait(1200);
  const b = await window.launcher.settings.save({ updates: { intervalMinutes: 60 } });
  await wait(1200);
  window.__TEST = {
    first: a.ok, second: b.ok,
    interval: b.settings.updates.intervalMinutes,
    autoCheck: b.settings.updates.autoCheck,
  };
})();
