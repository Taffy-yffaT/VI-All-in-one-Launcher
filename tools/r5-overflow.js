(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await wait(6000);
  const lines = [...document.querySelectorAll('.news-line')].map((n) => ({
    text: n.textContent.slice(0, 24),
    cw: n.clientWidth,
    sw: n.scrollWidth,
    over: n.scrollWidth > n.clientWidth + 1,
    rect: Math.round(n.getBoundingClientRect().right),
  }));
  const card = document.querySelector('.news').getBoundingClientRect();
  const list = document.querySelector('.news-list').getBoundingClientRect();
  window.__TEST = {
    card: { x: Math.round(card.x), right: Math.round(card.right), w: Math.round(card.width) },
    list: { x: Math.round(list.x), right: Math.round(list.right), w: Math.round(list.width) },
    lines,
  };
})();
