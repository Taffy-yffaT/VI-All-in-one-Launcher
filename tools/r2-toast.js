(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await wait(300);
  // simulate the silent-update notification the main process would push
  window.dispatchEvent(new CustomEvent('noop'));
  const fn = window.__testToast;
  if (typeof fn === 'function') fn('1 个仓库有新版本：ProjectLeonidaL/leonida build-784', 'ok');
  await wait(200);
  window.__TEST = {
    stackClass: document.querySelector('#toast-stack')?.className,
    toasts: document.querySelectorAll('#toast-stack .toast').length,
  };
})();
