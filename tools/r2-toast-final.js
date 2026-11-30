(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  window.__testToast('2 个端口可更新：leonida build-784', 'ok');
  await wait(700);
  const stack = document.getElementById('toast-stack');
  const r = stack.getBoundingClientRect();
  window.__TEST = {
    cls: stack.className,
    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    count: stack.children.length,
    text: stack.children[0]?.textContent,
  };
})();
