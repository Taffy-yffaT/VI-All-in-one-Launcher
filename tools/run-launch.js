// Starts a launch through the renderer API, lets it run for a few seconds and
// cancels it, so the launch IPC path, log mirroring and cancel handling are all
// exercised without leaving the game running.
window.__TEST = (async () => {
  const api = window.launcher;
  const built = await api.launch.build({ repo: 'trustno1-coder/VIctory-NVIDIA' });
  if (!built.ok) return { ok: false, stage: 'build', error: built.error };

  const started = await api.launch.start({ repo: 'trustno1-coder/VIctory-NVIDIA', skipPrecompile: true });
  if (!started.ok) return { ok: false, stage: 'start', error: started.error };
  const jobId = started.job.id;

  await new Promise((r) => setTimeout(r, 9000));
  const cancelled = await api.jobs.cancel({ jobId });
  await new Promise((r) => setTimeout(r, 1500));

  const state = await api.state();
  const running = (state.jobs || []).filter((j) => j.state === 'running');
  return {
    ok: true,
    args: built.args.join(' '),
    cancelAccepted: cancelled.ok,
    stillRunning: running.length,
    launches: state.stats && state.stats.launches,
  };
})();
