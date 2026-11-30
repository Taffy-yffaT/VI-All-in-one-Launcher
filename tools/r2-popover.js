(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  document.getElementById('repo-select').click();
  await wait(500);
  window.__TEST = {
    items: document.querySelectorAll('#repo-list .repo-item').length,
    withIcon: document.querySelectorAll('#repo-list .repo-logo img').length,
  };
})();
