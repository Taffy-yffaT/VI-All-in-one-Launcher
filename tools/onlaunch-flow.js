// Verifies the "precompile before launch" chain: enabling the switch makes
// launch:start run a precompile job first and only then spawn the port.
window.__TEST = (async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const api = window.launcher;
  const out = { events: [] };

  const offStart = api.jobs.onStart((snap) => out.events.push(`start:${snap.kind}`));
  const offEnd = api.jobs.onEnd((snap) => out.events.push(`end:${snap.kind}:${snap.state}`));
  const offLog = api.jobs.onLog(({ entry }) => {
    if (out.events.length < 400) out.events.push(`log:${entry.text.slice(0, 90)}`);
  });

  await api.settings.save({ precompile: { onLaunch: true, jobs: 2, mode: 'used' } });
  const started = await api.launch.start({ repo: 'trustno1-coder/VIctory-NVIDIA' });
  out.startOk = started.ok;
  out.startError = started.error || null;

  await wait(20000);
  const state = await api.state();
  out.running = (state.state.jobs || []).filter((j) => j.state === 'running').map((j) => j.kind);
  const launchJob = (state.state.jobs || []).find((j) => j.kind === 'launch');
  out.launchJobState = launchJob ? launchJob.state : null;
  out.launchJobLogs = launchJob ? launchJob.logs.slice(0, 14).map((l) => `[${l.level}] ${l.text.slice(0, 110)}`) : [];

  // cancel whatever is still running
  for (const j of (state.state.jobs || []).filter((x) => x.state === 'running')) await api.jobs.cancel({ jobId: j.id });
  await wait(1500);

  await api.settings.save({ precompile: { onLaunch: false } });
  offStart();
  offEnd();
  offLog();
  out.eventSample = out.events.slice(0, 12);
  out.eventCount = out.events.length;
  return out;
})();
