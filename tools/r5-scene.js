(async () => {
  const out = {};
  try {
    const lib = await window.launcher.we.library({ limit: 0 });
    out.libOk = Boolean(lib && lib.ok);
    out.total = lib && lib.total;
    const scene = (lib.items || []).find((it) => it.type === 'scene');
    out.sceneId = scene && scene.id;
    out.sceneTitle = scene && scene.title;
    const applied = await window.launcher.we.apply({ id: out.sceneId });
    out.applyOk = Boolean(applied && applied.ok);
    out.kind = applied && applied.wallpaper && applied.wallpaper.kind;
    out.sceneUrl = applied && applied.wallpaper && applied.wallpaper.sceneUrl;
    await new Promise((r) => setTimeout(r, 7000));
    const frame = document.getElementById('wallpaper-scene');
    out.iframeHidden = frame ? frame.hidden : null;
    out.iframeSrc = frame ? String(frame.getAttribute('src') || '').slice(0, 120) : null;
    out.bodyClass = document.body.className;
    let inner = null;
    try {
      const doc = frame && frame.contentDocument;
      inner = doc ? { test: doc.defaultView && doc.defaultView.__TEST } : { crossOrigin: true };
    } catch (err) {
      inner = { error: String(err && err.message) };
    }
    out.inner = inner;
    out.imgBg = (document.getElementById('wallpaper-image').style.backgroundImage || '').slice(0, 60);
    out.videoHidden = document.getElementById('wallpaper-video').hidden;
  } catch (err) {
    out.error = String((err && err.message) || err);
  }
  window.__TEST = out;
})();
