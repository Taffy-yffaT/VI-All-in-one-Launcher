(async () => {
  const out = {};
  try {
    const lib = await window.launcher.we.library({ limit: 0 });
    const scene = (lib.items || []).find((it) => it.type === 'scene' && it.id === '3797603306');
    const applied = await window.launcher.we.apply({ id: scene ? scene.id : '3797603306' });
    out.kind = applied && applied.wallpaper && applied.wallpaper.kind;
    await new Promise((r) => setTimeout(r, 9000));
    out.ready = true;
  } catch (err) {
    out.error = String((err && err.message) || err);
  }
  window.__TEST = out;
})();
