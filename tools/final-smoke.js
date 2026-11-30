// Runs INSIDE the renderer (injected via LAUNCHER_VI_SCRIPT) for a final smoke test.
window.__TEST = (async () => {
  const api = window.launcher;
  const log = [];
  const step = async (name, fn) => {
    try {
      log.push(`${name}: ${JSON.stringify(await fn())}`);
    } catch (err) {
      log.push(`${name}: THREW ${String((err && err.message) || err)}`);
    }
  };

  await step('state.version', async () => {
    const r = await api.state();
    return { version: r.state.version, dataDir: r.state.dataDir, cacheDir: r.state.cacheDir, adapters: r.state.adapters };
  });
  await step('paths', async () => (await api.paths()).paths);
  await step('catalog', async () => {
    const r = await api.catalog.list({});
    const ps = r.projects || [];
    return {
      projects: ps.length,
      deployable: ps.filter((p) => p.deployable).length,
      withPreload: ps.filter((p) => p.deployable && p.preload).length,
      families: [...new Set(ps.map((p) => p.family))].sort(),
      adapters: r.adapters,
      generatedAt: r.generatedAt,
    };
  });
  await step('launch.build(victory)', async () => {
    const r = await api.launch.build({ repo: 'trustno1-coder/VIctory-NVIDIA' });
    return { ok: r.ok, error: r.error || '', exe: r.exe, args: r.args, env: r.env };
  });
  await step('launch.build(skip)', async () => {
    const r = await api.launch.build({ repo: 'Marvisak/VIctory' });
    return { ok: r.ok, error: r.error || '' };
  });
  await step('launch.build(notDeployed)', async () => {
    const r = await api.launch.build({ repo: 'ProjectLeonidaL/leonida' });
    return { ok: r.ok, error: r.error || '' };
  });
  await step('precompile.info(victory)', async () => {
    const r = await api.precompile.info({ repo: 'trustno1-coder/VIctory-NVIDIA' });
    return { supported: r.supported, cacheDir: r.cacheDir, jobs: r.jobs, preload: r.preload && r.preload.argsTemplate };
  });
  await step('precompile.info(cool_fox)', async () => {
    const r = await api.precompile.info({ repo: 'DoubleGhosty/cool_fox' });
    return { supported: r.supported, reason: r.reason, preload: r.preload && r.preload.argsTemplate };
  });
  await step('settings.roundtrip', async () => {
    const before = (await api.settings.get()).settings;
    const r = await api.settings.save({ params: { ...before.params, fps: 144 } });
    const after = (await api.settings.get()).settings;
    await api.settings.save({ params: before.params });
    return { saved: r.ok, fpsDuring: after.params.fps, fpsAfter: (await api.settings.get()).settings.params.fps };
  });
  await step('game.detect', async () => {
    const r = await api.game.detect({});
    return { ok: r.ok, dir: r.dir || (r.game && r.game.dir), exe: r.exe || (r.game && r.game.exe) };
  });
  return log;
})();
