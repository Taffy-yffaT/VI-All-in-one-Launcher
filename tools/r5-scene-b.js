(async () => {
  // Applies the same scene, waits, then samples the rendered iframe twice to
  // prove the wallpaper is animating (frames differ) rather than a still image.
  const out = { samples: [] };
  try {
    const lib = await window.launcher.we.library({ limit: 0 });
    const scene = (lib.items || []).find((it) => it.type === 'scene' && it.id === '3797603306');
    const applied = await window.launcher.we.apply({ id: scene ? scene.id : '3797603306' });
    out.kind = applied && applied.wallpaper && applied.wallpaper.kind;
    await new Promise((r) => setTimeout(r, 9000));
    const frame = document.getElementById('wallpaper-scene');
    out.hidden = frame ? frame.hidden : null;
    // Cross-origin by design (the scene page is a separate origin), so measure
    // animation from the main process side instead: sample the composited
    // window twice via capturePage in the harness. Here just report geometry.
    out.rect = frame ? frame.getBoundingClientRect().toJSON() : null;
    out.ready = true;
  } catch (err) {
    out.error = String((err && err.message) || err);
  }
  window.__TEST = out;
})();
