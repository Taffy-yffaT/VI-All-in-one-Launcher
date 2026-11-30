// Runs INSIDE the renderer (injected by LAUNCHER_VI_SCRIPT) to exercise the real
// IPC surface end-to-end: deploy -> state -> launch preview -> precompile info.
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

  const waitJob = (jobId) =>
    new Promise((resolve) => {
      const offEnd = api.jobs.onEnd((e) => {
        if (e.id !== jobId) return;
        offEnd();
        resolve({ state: e.state, error: e.error || '', logs: (e.logs || []).slice(-4).map((l) => l.text) });
      });
    });

  await step('api', async () => Object.keys(api));
  let jobId = '';
  await step('deploy.start', async () => {
    const res = await api.deploy.start({ repo: 'OnlyMoisties/GTA6-BootTest' });
    jobId = res.job && res.job.id;
    return { ok: res.ok, error: res.error || '', jobId };
  });
  if (jobId) await step('deploy.end', () => waitJob(jobId));
  await step('state', async () => Object.keys((await api.state()).state.installed || {}));
  await step('launch.build', async () => {
    const r = await api.launch.build({ repo: 'OnlyMoisties/GTA6-BootTest' });
    return { ok: r.ok, error: r.error || '', args: r.args, env: r.env, exe: r.exe };
  });
  await step('precompile.info(boottest)', async () => {
    const r = await api.precompile.info({ repo: 'OnlyMoisties/GTA6-BootTest' });
    return { supported: r.supported, reason: r.reason, cacheDir: r.cacheDir };
  });
  await step('precompile.info(victory)', async () => {
    const r = await api.precompile.info({ repo: 'trustno1-coder/VIctory-NVIDIA' });
    return { supported: r.supported, cacheDir: r.cacheDir, preload: r.preload && r.preload.argsTemplate };
  });
  await step('catalog', async () => {
    const r = await api.catalog.list({});
    return { projects: (r.projects || []).length, deployable: (r.projects || []).filter((p) => p.deployable).length };
  });
  await step('deploy.remove', async () => {
    const r = await api.deploy.remove({ repo: 'OnlyMoisties/GTA6-BootTest' });
    return { ok: r.ok, error: r.error || '' };
  });
  return log;
})();
