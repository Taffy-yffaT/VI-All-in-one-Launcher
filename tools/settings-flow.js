// Exercises the settings panels through real inputs: game directory field,
// launch params selects, precompile cache mode/dir, then verifies persistence
// via settings:get and re-render.
window.__TEST = (async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const api = window.launcher;
  const out = {};

  const setInput = (node, value) => {
    node.value = value;
    node.dispatchEvent(new Event('change', { bubbles: true }));
    node.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const setSelect = (node, value) => {
    node.value = value;
    node.dispatchEvent(new Event('change', { bubbles: true }));
  };

  // Settings -> game panel
  document.querySelector('#btn-settings').click();
  await wait(900);

  // Params panel: change res/dlss/framegen/fps through the real selects.
  document.querySelector('#settings-nav button[data-panel="params"]').click();
  await wait(500);
  const selects = Array.from(document.querySelectorAll('#settings-panels select'));
  out.paramSelects = selects.length;
  const paramState = { selects: selects.map((s) => s.options[0] && s.value) };
  // find the res select (has 4k option)
  const resSel = selects.find((s) => Array.from(s.options).some((o) => o.value === '4k'));
  const dlssSel = selects.find((s) => Array.from(s.options).some((o) => o.value === 'ultraperformance'));
  const fgSel = selects.find((s) => Array.from(s.options).some((o) => o.value === '4'));
  const fpsSel = selects.find((s) => Array.from(s.options).some((o) => o.value === '60'));
  if (resSel) setSelect(resSel, '4k');
  if (dlssSel) setSelect(dlssSel, 'balanced');
  if (fgSel) setSelect(fgSel, '3');
  if (fpsSel) setSelect(fpsSel, '60');
  await wait(800);

  const afterParams = (await api.settings.get()).settings.params;
  out.paramsSaved = { res: afterParams.res, dlss: afterParams.dlss, framegen: afterParams.framegen, fps: afterParams.fps };

  // Precompile panel: switch cache mode to per-port and set a custom dir.
  document.querySelector('#settings-nav button[data-panel="precompile"]').click();
  await wait(500);
  const pre = (await api.settings.get()).settings.precompile;
  out.preCacheMode = pre.cacheMode;
  out.preDir = pre.cacheDir;

  const cacheModeSel = Array.from(document.querySelectorAll('#settings-panels select')).find((s) =>
    Array.from(s.options).some((o) => o.value === 'perPort')
  );
  if (cacheModeSel) setSelect(cacheModeSel, 'perPort');
  await wait(600);
  const afterMode = (await api.settings.get()).settings.precompile;
  out.cacheModeSaved = afterMode.cacheMode;

  // Build the launch args to confirm the new params flow into the command line.
  const built = await api.launch.build({ repo: 'trustno1-coder/VIctory-NVIDIA' });
  out.launchArgs = built.ok ? built.args.join(' ') : built.error;

  // Restore sane defaults so the shipped state is not polluted.
  await api.settings.save({ params: { res: '1440', dlss: 'quality', framegen: 0, fps: 1000 }, precompile: { cacheMode: 'shared' } });
  const restored = (await api.settings.get()).settings;
  out.restored = { res: restored.params.res, dlss: restored.params.dlss, framegen: restored.params.framegen, fps: restored.params.fps, cacheMode: restored.precompile.cacheMode };
  return out;
})();
