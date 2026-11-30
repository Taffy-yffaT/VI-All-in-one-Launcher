(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const events = [];
  window.launcher.updates.onChange((r) => events.push({ at: 'updates:changed', updates: (r.updates || []).map((u) => u.repo + ' ' + u.current + '->' + u.latest) }));
  window.launcher.jobs.onEnd((s) => events.push({ at: 'job:end', label: s.label, state: s.state }));
  const before = (await window.launcher.state()).state.settings.installed['ProjectLeonidaL/leonida'].version;
  const res = await window.launcher.updates.check({ force: true });
  const planned = (res.updates || []).map((u) => u.repo + ' ' + u.current + '->' + u.latest);
  let after = before;
  for (let i = 0; i < 90; i++) {
    await wait(1000);
    const st = (await window.launcher.state()).state;
    after = st.settings.installed['ProjectLeonidaL/leonida'].version;
    if (after !== before) break;
  }
  await wait(1500);
  const st2 = (await window.launcher.state()).state;
  window.__TEST = {
    before, planned, after,
    autoApply: st2.settings.updates.autoApply,
    leftInQueue: (st2.settings.updates.lastResult?.updates || []).map((u) => u.repo),
    events,
    toastCount: document.querySelectorAll('#toast-stack .toast').length,
    toastText: (document.querySelector('#toast-stack .toast')?.textContent || '').slice(0, 60),
  };
})();
