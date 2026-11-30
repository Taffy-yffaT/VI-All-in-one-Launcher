(async () => {
  const out = {};
  for (const repo of ['trustno1-coder/VIctory-NVIDIA', 'LooperSalty/AnyXboxX', 'ProjectLeonidaL/leonida']) {
    const b = await window.launcher.launch.build({ repo });
    out[repo] = b.ok ? { exe: b.exe.split('\\').slice(-1)[0], args: b.args.slice(0, 10), envKeys: Object.keys(b.env || {}) } : { error: b.error };
  }
  const pre = {};
  for (const repo of ['trustno1-coder/VIctory-NVIDIA', 'LooperSalty/AnyXboxX', 'ProjectLeonidaL/leonida']) {
    const p = await window.launcher.precompile.info({ repo });
    pre[repo] = { supported: p.supported, reason: p.reason || null, cacheDir: p.cacheDir ? p.cacheDir.split('\\').slice(-2).join('/') : null };
  }
  window.__TEST = { launch: out, precompile: pre };
})();
