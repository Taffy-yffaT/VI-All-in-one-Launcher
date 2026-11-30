(async () => {
  const out = { steps: [] };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const snap = (label) => {
    const frame = document.getElementById('wallpaper-scene');
    const video = document.getElementById('wallpaper-video');
    const img = document.getElementById('wallpaper-image');
    out.steps.push({
      label,
      kind: S_kind(),
      body: document.body.className,
      frameHidden: frame.hidden,
      frameSrc: String(frame.getAttribute('src') || '').slice(0, 60),
      videoHidden: video.hidden,
      videoSrc: String(video.getAttribute('src') || '').slice(0, 40),
      imgOpacity: img.style.opacity,
    });
  };
  const S_kind = () => (window.launcher ? 'n/a' : 'n/a');
  try {
    const lib = await window.launcher.we.library({ limit: 0 });
    const items = lib.items || [];
    const scene = items.find((i) => i.type === 'scene');
    const video = items.find((i) => i.type === 'video');
    out.sceneTitle = scene && scene.title;
    out.videoTitle = video && video.title;

    await window.launcher.we.apply({ id: scene.id });
    await wait(6000);
    snap('scene');

    await window.launcher.we.apply({ id: video.id });
    await wait(3500);
    snap('video');

    await window.launcher.we.apply({ id: scene.id });
    await wait(6000);
    snap('scene-again');

    await window.launcher.wallpaper.set({ enabled: false });
    await wait(1200);
    snap('off');
    out.ok = true;
  } catch (err) {
    out.error = String((err && err.message) || err);
  }
  window.__TEST = out;
})();
