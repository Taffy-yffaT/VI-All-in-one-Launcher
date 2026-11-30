// Renderer-side script: open the repo popover so the screenshot shows the list.
window.__TEST = (async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const sel = document.querySelector('#repo-select');
  sel.click();
  await sleep(400);
  const list = document.querySelector('#repo-list');
  return {
    open: !document.querySelector('#repo-popover').hidden,
    items: list ? list.children.length : 0,
    first: list && list.children[0] ? list.children[0].textContent.slice(0, 60) : '',
  };
})();
