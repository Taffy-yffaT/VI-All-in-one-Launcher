// Deploys a small port, then opens the console view so the log stream and the
// progress rendering can be checked in one screenshot.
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
  await new Promise((r) => setTimeout(r, 1200));
  document.getElementById('btn-task-console')?.click();
  return { ok: done.state === 'done', state: done.state, error: done.error || '' };
})();
