(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const api = window.launcher;
  const beforeRes = await api.state();
  const before = beforeRes.state || beforeRes;
  const installed = before.installed['ProjectLeonidaL/leonida'];
  const res = await api.updates.apply({ repo: 'ProjectLeonidaL/leonida' });
  if (!res?.ok) {
    window.__TEST = { step: 'apply', error: res?.error };
    return;
  }
  const jobId = res.job?.id;
  let last = null;
  for (let i = 0; i < 240; i += 1) {
    await wait(1000);
    const list = await api.jobs.list();
    last = (list.jobs || list || []).find((j) => j.id === jobId) || null;
    if (last && (last.state === 'done' || last.state === 'failed')) break;
  }
  const afterRes = await api.state();
  const after = afterRes.state || afterRes;
  const next = after.installed['ProjectLeonidaL/leonida'];
  window.__TEST = {
    jobId,
    state: last?.state,
    beforeVersion: installed?.version || null,
    afterVersion: next?.version || null,
    exe: next?.exe || null,
    updatesLeft: (after.updates?.updates || []).map((u) => u.repo),
    logs: (last?.logs || []).slice(-6).map((l) => `${l.level}: ${l.message}`),
  };
})();
