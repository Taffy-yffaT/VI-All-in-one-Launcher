// Click-driven test of the real user paths: home launch button, quick-params
// expand button, settings navigation, repo popover, and library entry.
window.__TEST = (async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const api = window.launcher;
  const out = {};

  // 1) Home: the launch button must exist and reflect the deployed repo.
  const launchBtn = document.querySelector('#btn-launch');
  out.homeTitle = launchBtn.querySelector('#launch-title')?.textContent;
  out.homeSub = launchBtn.querySelector('#launch-sub')?.textContent;
  out.repoLabel = document.querySelector('#repo-select-label')?.textContent;

  // 2) Expand button opens the quick params popover.
  document.querySelector('#btn-expand').click();
  await wait(500);
  const quick = document.querySelector('#quick-popover');
  out.quickOpen = !!quick && !quick.hidden;
  out.quickFields = quick ? quick.querySelectorAll('#quick-body .field').length : 0;
  out.quickLabels = quick
    ? Array.from(quick.querySelectorAll('#quick-body .field-label')).map((n) => n.textContent).join('|')
    : '';
  document.querySelector('#btn-expand').click();
  await wait(250);
  out.quickClosed = quick.hidden;

  // 3) Gear opens settings on the game panel.
  document.querySelector('#btn-settings').click();
  await wait(900);
  out.settingsView = !document.querySelector('#view-settings').hidden;
  out.activePanel = document.querySelector('#settings-nav button.active')?.textContent?.trim();
  out.gameDirValue = document.querySelector('#settings-panels input')?.value;

  // 4) Navigate settings panels.
  const navs = Array.from(document.querySelectorAll('#settings-nav button'));
  out.panelCount = navs.length;
  out.panels = [];
  for (const nav of navs) {
    nav.click();
    await wait(300);
    out.panels.push(document.querySelector('#settings-nav button.active')?.textContent?.trim());
  }

  // 5) Back to home, then open the repo popover.
  document.querySelector('#btn-back').click();
  await wait(500);
  out.backHome = !document.querySelector('#view-home').hidden;
  document.querySelector('#repo-select').click();
  await wait(700);
  const pop = document.querySelector('#repo-popover');
  out.popoverOpen = !pop.hidden;
  out.popoverRows = pop.querySelectorAll('.repo-item').length;
  out.deployableRows = pop.querySelectorAll('.repo-item:not(.disabled)').length;
  out.installedRows = pop.querySelectorAll('.repo-item-tag.installed').length;
  pop.querySelector('.repo-item:not(.disabled)')?.click();
  await wait(500);
  out.popoverClosedAfterPick = pop.hidden;
  out.picked = document.querySelector('#repo-select-label')?.textContent;

  out.selectedRepo = (await api.state()).state.settings.ui.selectedRepo;
  return out;
})();
