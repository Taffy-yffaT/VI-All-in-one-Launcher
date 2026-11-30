// Open the quick-parameter popover (the chevron button next to 启动游戏).
window.__TEST = (async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  document.querySelector('#btn-expand').click();
  await sleep(500);
  const pop = document.querySelector('#quick-popover');
  return {
    open: pop && !pop.hidden,
    rows: pop ? pop.querySelectorAll('.quick-row, .row, label').length : 0,
    text: pop ? pop.textContent.replace(/\s+/g, ' ').slice(0, 220) : '',
  };
})();
