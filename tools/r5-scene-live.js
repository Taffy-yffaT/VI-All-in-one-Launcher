(async () => {
  const out = { beats: [] };
  try {
    window.addEventListener('message', (event) => {
      const data = event.data;
      if (data && data.type === 'launcher-scene-stats') out.beats.push(data);
    });
    const lib = await window.launcher.we.library({ limit: 0 });
    const scene = (lib.items || []).find((it) => it.type === 'scene' && it.id === '3797603306');
    const applied = await window.launcher.we.apply({ id: scene ? scene.id : '3797603306' });
    out.kind = applied && applied.wallpaper && applied.wallpaper.kind;
    await new Promise((r) => setTimeout(r, 10000));
    out.frameCount = out.beats.length;
    out.first = out.beats[0] || null;
    out.last = out.beats[out.beats.length - 1] || null;
  } catch (err) {
    out.error = String((err && err.message) || err);
  }
  window.__TEST = out;
})();
