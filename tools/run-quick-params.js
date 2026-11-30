// Exercises the quick launch-parameter popover end to end: change resolution,
// DLSS, frame generation and FPS, then confirm the built command line follows.
window.__TEST = (async () => {
  const api = window.launcher;
  const out = {};
  document.getElementById('btn-expand')?.click();
  await new Promise((r) => setTimeout(r, 300));
  const body = document.getElementById('quick-body');
  out.quickRendered = !!body && body.children.length > 0;

  // set values through the same code path the UI uses
  const before = await api.launch.build({ repo: 'trustno1-coder/VIctory-NVIDIA' });
  out.before = before.ok ? before.args.join(' ') : before.error;

  await api.settings.save({
    params: { res: '4k', dlss: 'balanced', framegen: 3, fgType: 'fsr4', fps: 90, seriesS: true },
  });
  const after = await api.launch.build({ repo: 'trustno1-coder/VIctory-NVIDIA' });
  out.after = after.ok ? after.args.join(' ') : after.error;

  await api.settings.save({
    params: { res: '1440', dlss: 'quality', framegen: 0, fgType: 'auto', fps: 1000, seriesS: false },
  });
  const restored = await api.launch.build({ repo: 'trustno1-coder/VIctory-NVIDIA' });
  out.restored = restored.ok ? restored.args.join(' ') : restored.error;
  out.ok = out.after.includes('--res 4k') && out.after.includes('--framegen 3') && out.after.includes('--series-s');
  return out;
})();
