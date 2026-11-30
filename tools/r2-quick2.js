(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const pop = document.getElementById('quick-popover');
  const trace = [];
  const obs = new MutationObserver(() => trace.push({ hidden: pop.hidden, cls: pop.className }));
  obs.observe(pop, { attributes: true, attributeFilter: ['hidden', 'class', 'style'] });
  document.getElementById('btn-expand').click();
  trace.push({ afterClick: pop.hidden });
  await wait(600);
  obs.disconnect();
  const rect = pop.getBoundingClientRect();
  window.__TEST = {
    hidden: pop.hidden,
    rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
    fields: pop.querySelectorAll('.field').length,
    trace: trace.slice(0, 8),
  };
})();
