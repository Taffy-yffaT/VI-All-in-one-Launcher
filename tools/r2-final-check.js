(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const errors = [];
  const origErr = console.error;
  console.error = (...a) => { errors.push(String(a[0])); origErr.apply(console, a); };
  window.addEventListener('error', (e) => errors.push('window.onerror: ' + e.message));

  const panels = ['game', 'params', 'precompile', 'cloud', 'appearance', 'about'];
  const panelState = {};
  for (const p of panels) {
    document.querySelector(`#settings-nav button[data-panel="${p}"]`).click();
    await wait(260);
    const root = document.getElementById('settings-panels');
    panelState[p] = { cards: root.querySelectorAll('.card').length, text: (root.textContent || '').replace(/\s+/g, ' ').slice(0, 40) };
  }
  document.querySelector('#settings-nav button[data-panel="game"]').click();
  await wait(200);

  const st = await window.launcher.state();
  const cat = await window.launcher.catalog.list();
  const withIcon = (cat.projects || []).filter((p) => p.icon).length;
  const news = await window.launcher.news.feed({ limit: 8, days: 14 });
  const build = await window.launcher.launch.build({ repo: 'trustno1-coder/VIctory-NVIDIA' });

  window.__TEST = {
    panels: panelState,
    errors,
    version: st.state?.version,
    projects: (cat.projects || []).length,
    deployable: (cat.projects || []).filter((p) => p.deployable).length,
    withIcon,
    newsItems: news.items?.length,
    newsFirst: news.items?.[0]?.title?.slice(0, 30),
    buildArgs: build.args,
    wallpaperEnabled: st.state?.settings?.wallpaper?.enabled,
    scale: st.state?.settings?.ui?.scale,
    updateChipVisible: !document.getElementById('update-chip').hidden,
    gearPaths: document.querySelectorAll('#btn-settings svg path').length,
  };
})();
