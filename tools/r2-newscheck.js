(() => {
  const list = document.getElementById('news-list');
  window.__TEST = {
    scrollTop: list.scrollTop,
    scrollHeight: list.scrollHeight,
    clientHeight: list.clientHeight,
    items: list.querySelectorAll('.news-item').length,
    firstText: list.querySelector('.news-item .news-line')?.textContent?.slice(0, 40),
  };
})();
