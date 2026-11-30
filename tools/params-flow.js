// Covers the remaining param surface through the real widgets: Series S switch,
// advanced --set key/value rows, and the "precompile before launch" switch.
window.__TEST = (async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const api = window.launcher;
  const out = {};

  const rowText = (node) => (node.closest('.row, .field')?.textContent || '').trim();
  const switches = () => Array.from(document.querySelectorAll('#settings-panels button.switch'));

  document.querySelector('#btn-settings').click();
  await wait(900);
  document.querySelector('#settings-nav button[data-panel="params"]').click();
  await wait(600);

  // Series S switch
  const all = switches();
  out.switchCount = all.length;
  out.switchRows = all.map(rowText);
  const series = all.find((s) => rowText(s).includes('Series S'));
  out.foundSeriesS = !!series;
  if (series) {
    series.click();
    await wait(800);
  }
  out.seriesS = (await api.settings.get()).settings.params.seriesS;

  // Advanced --set rows: add one row, fill key/value, blur to commit.
  const addBtn = Array.from(document.querySelectorAll('#settings-panels button')).find((b) => /添加|新增/.test(b.textContent));
  if (addBtn) {
    addBtn.click();
    await wait(600);
    const inputs = Array.from(document.querySelectorAll('#settings-panels input[placeholder]'));
    const keyIn = inputs.find((i) => /^[A-Z_]+$/.test(i.placeholder));
    const valIn = inputs.find((i) => i.placeholder === '1');
    if (keyIn) {
      keyIn.value = 'VICTORY_MENU_DLSS';
      keyIn.dispatchEvent(new Event('input', { bubbles: true }));
      keyIn.dispatchEvent(new Event('change', { bubbles: true }));
      keyIn.dispatchEvent(new Event('blur', { bubbles: true }));
    }
    if (valIn) {
      valIn.value = 'dlaa';
      valIn.dispatchEvent(new Event('input', { bubbles: true }));
      valIn.dispatchEvent(new Event('change', { bubbles: true }));
      valIn.dispatchEvent(new Event('blur', { bubbles: true }));
    }
    await wait(900);
    out.extraSets = (await api.settings.get()).settings.params.extraSets;
  }

  const built = await api.launch.build({ repo: 'trustno1-coder/VIctory-NVIDIA' });
  out.launchArgs = built.ok ? built.args.join(' ') : built.error;

  // Precompile panel: "启动前预编译" switch.
  document.querySelector('#settings-nav button[data-panel="precompile"]').click();
  await wait(600);
  const pre = switches().find((s) => rowText(s).includes('启动前'));
  out.foundOnLaunch = !!pre;
  if (pre) pre.click();
  await wait(800);
  out.onLaunch = (await api.settings.get()).settings.precompile.onLaunch;

  // Restore.
  await api.settings.save({ params: { seriesS: false, extraSets: [], extraArgs: [] }, precompile: { onLaunch: false } });
  const r = (await api.settings.get()).settings;
  out.restored = { seriesS: r.params.seriesS, extraSets: r.params.extraSets.length, onLaunch: r.precompile.onLaunch };
  return out;
})();
