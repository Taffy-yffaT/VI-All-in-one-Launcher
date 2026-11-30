(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const errors = [];
  window.addEventListener('error', (e) => errors.push(e.message));
  const st = await window.launcher.state();
  const s = st.state.settings;
  const cat = await window.launcher.catalog.list();
  const ports = {};
  for (const repo of Object.keys(s.installed || {})) {
    const b = await window.launcher.launch.build({ repo });
    ports[repo] = b.ok ? { exe: b.exe.split('\\').slice(-1)[0], args: b.args.length, env: Object.keys(b.env || {}).length } : { error: b.error };
  }
  const upd = await window.launcher.updates.check({ force: false });
  window.__TEST = {
    version: st.state.version,
    wallpaper: s.wallpaper,
    scale: s.ui.scale,
    updates: { autoCheck: s.updates.autoCheck, interval: s.updates.intervalMinutes, autoApply: s.updates.autoApply, lastResult: upd.result ? { checked: upd.result.checked, updates: (upd.result.updates || []).length } : null },
    projects: (cat.projects || []).length,
    withIcon: (cat.projects || []).filter((p) => p.icon).length,
    ports,
    errors,
  };
})();
