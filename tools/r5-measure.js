(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await wait(6000);
  const rect = (sel) => {
    const node = document.querySelector(sel);
    if (!node) return null;
    const r = node.getBoundingClientRect();
    const cs = getComputedStyle(node);
    return {
      x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      bottom: Math.round(r.bottom), bg: cs.backgroundColor, color: cs.color,
    };
  };
  window.__TEST = {
    win: { w: innerWidth, h: innerHeight },
    dock: rect('.home-dock'),
    news: rect('.news'),
    newsList: rect('.news-list'),
    actions: rect('.home-actions'),
    repoSelect: rect('#repo-select'),
    launch: rect('#btn-launch'),
    titlebar: rect('.titlebar'),
    body: document.body.className,
    wallpaper: window.__lastWallpaper || null,
  };
})();
