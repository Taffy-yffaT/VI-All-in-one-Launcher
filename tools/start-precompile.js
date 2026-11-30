// Starts a real precompile job through the renderer API so the task strip and
// console can be inspected in a screenshot.
window.__TEST = (async () => {
  const api = window.launcher;
  const res = await api.precompile.start({ repo: 'trustno1-coder/VIctory-NVIDIA' });
  return { started: res.ok, error: res.error || '', jobId: res.job && res.job.id };
})();
