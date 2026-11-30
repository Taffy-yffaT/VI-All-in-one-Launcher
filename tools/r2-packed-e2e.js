(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const repo = 'ZigZagBoi1/ScarlettPort';
  const started = await window.launcher.deploy.start({ repo });
  let snap = null;
  const done = new Promise((resolve) => {
    const off = window.launcher.jobs.onEnd((s) => {
      if (s.id === started.jobId) { snap = s; off(); resolve(); }
    });
    setTimeout(resolve, 240000);
  });
  await done;
  const build = await window.launcher.launch.build({ repo });
  const pre = await window.launcher.precompile.info({ repo });
  const st = await window.launcher.state();
  window.__TEST = {
    deploy: snap ? { state: snap.state, error: snap.error || null, logTail: (snap.logs || []).slice(-4).map((l) => String(l.text || l).slice(0, 90)) } : null,
    installed: Object.keys(st.state?.installed || {}),
    build: build.ok ? { exe: build.exe.split('\\').slice(-2).join('/'), args: build.args, envKeys: Object.keys(build.env || {}) } : { error: build.error },
    precompile: { supported: pre.supported, reason: pre.reason || null },
  };
})();
