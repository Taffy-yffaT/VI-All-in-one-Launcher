(async () => {
  const out = { steps: [] };
  const api = window.launcher;

  const readVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  for (const id of ['3451671023', '2359043440', '3797603306']) {
    const res = await api.we.apply({ id });
    await new Promise((r) => setTimeout(r, 900));
    const state = await api.state();
    const theme = state.state.theme || {};
    out.steps.push({
      id,
      title: state.state.settings.wallpaper.weTitle,
      ok: res.ok,
      themeSource: theme.source,
      themePrimary: theme.primary,
      coverage: theme.coverage,
      cssPink: readVar('--pink'),
      cssBg: readVar('--bg'),
      cssPlum: readVar('--plum'),
    });
  }
  out.ok = true;
  window.__TEST = out;
})();
