(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  document.getElementById('btn-expand').click();
  await wait(400);
  window.__TEST = { open: !document.getElementById('quick-popover').hidden, fields: document.querySelectorAll('#quick-body .field').length };
})();
