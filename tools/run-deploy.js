// Runs a real deploy through the renderer API, waits for it, then reports the
// tail of the job log. Used to verify the full IPC -> engine -> UI path.
window.__TEST = (async () => {
  const api = window.launcher;
  const start = await api.deploy.start({ repo: 'OnlyMoisties/GTA6-BootTest' });
  if (!start.ok) return { ok: false, error: start.error };
  const jobId = start.job.id;
  const done = await new Promise((resolve) => {
    const off = api.jobs.onEnd((snap) => {
      if (snap && snap.id === jobId) {
        off();
        resolve(snap);
      }
    });
    setTimeout(() => resolve({ state: 'timeout' }), 240000);
  });
  return {
    ok: done.state === 'done',
    state: done.state,
    error: done.error || '',
    logs: (done.logs || []).slice(-10).map((l) => `[${l.level}] ${l.text}`.slice(0, 150)),
  };
})();
