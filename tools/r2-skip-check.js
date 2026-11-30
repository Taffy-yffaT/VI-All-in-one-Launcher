(async () => {
  const skipped = ['Marvisak/VIctory', 'ItsNotRexed/Leonida', 'Aoody743/MetalVI'];
  const out = {};
  for (const repo of skipped) {
    const b = await window.launcher.launch.build({ repo });
    const d = await window.launcher.deploy.start({ repo });
    out[repo] = { launch: b.ok ? 'ok' : b.error, deploy: d.ok ? 'started' : d.error };
  }
  const cat = await window.launcher.catalog.list();
  const skip = (cat.projects || []).filter((p) => !p.deployable);
  window.__TEST = {
    results: out,
    skippedCount: skip.length,
    sampleReasons: skip.slice(0, 3).map((p) => ({ repo: p.repo, reason: p.skipReason })),
  };
})();
