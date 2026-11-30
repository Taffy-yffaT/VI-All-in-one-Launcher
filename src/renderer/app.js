'use strict';
/* VI All-in-one Launcher — renderer. Plain DOM, no framework: the app is small enough and
   it keeps the bundle dependency-free. */

const api = window.launcher;

// ─────────────────────────────────────────────────────────────── utilities ──
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function fmtBytes(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let value = bytes;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value.toFixed(value >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function fmtTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function relTime(iso) {
  if (!iso) return '';
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const min = Math.round(ms / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

function toast(message, kind = '', ms = 0) {
  const stack = $('#toast-stack');
  const node = el('div', { class: `toast ${kind}`, text: message });
  stack.appendChild(node);
  setTimeout(() => {
    node.style.transition = 'opacity .2s ease, transform .2s ease';
    node.style.opacity = '0';
    node.style.transform = 'translateY(6px)';
    setTimeout(() => node.remove(), 220);
  }, ms || (kind === 'err' ? 6000 : 3200));
}

function toastTopLeft(message, kind = '') {
  const stack = $('#toast-stack');
  stack.classList.add('top-left');
  stack.classList.toggle('clear-nav', S.view === 'settings');
  const node = el('div', { class: `toast ${kind}`, text: message });
  stack.appendChild(node);
  setTimeout(() => {
    node.style.transition = 'opacity .2s ease, transform .2s ease';
    node.style.opacity = '0';
    node.style.transform = 'translateX(-10px)';
    setTimeout(() => {
      node.remove();
      if (!stack.children.length) stack.classList.remove('top-left');
    }, 220);
  }, 5200);
}

function debounce(fn, ms = 160) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// ─────────────────────────────────────────────────────────────────── state ──
const S = {
  state: null, // app:state snapshot
  settings: null,
  projects: [],
  installed: {},
  selectedRepo: '',
  view: 'home',
  filter: 'deployable',
  search: '',
  repoSearch: '',
  jobs: new Map(),
  activeJobId: '',
  consoleLog: [],
  follow: true,
  ready: false,
  icons: {}, // repo -> data URL (site logo or owner avatar)
  news: [],
  updates: [],
  profiles: [], // auto-detected launch profiles for deployed ports
};

const LAUNCH_TEXT = {
  none: ['启动游戏', '选择仓库后继续'],
  skip: ['启动游戏', '该仓库暂不可部署'],
  notDeployed: ['启动游戏', '尚未部署，先点「部署」'],
  noGame: ['启动游戏', '请先在设置里选择游戏目录'],
  ready: ['启动游戏', '准备就绪'],
  busy: ['启动中', '游戏进程已启动'],
  // A self-test port renders one probe frame and exits on purpose; calling that
  // a "game launch" would be a lie the user finds out about five seconds later.
  selfTest: ['运行自检', '该端口只验证转译工具链，不会进入游戏'],
};

// ─────────────────────────────────────────────────────────────────── views ──
function setView(view) {
  S.view = view;
  for (const name of ['home', 'library', 'settings', 'console']) {
    const node = $(`#view-${name}`);
    if (node) node.hidden = name !== view;
  }
  $('#btn-back').hidden = view === 'home';
  if (view === 'settings') {
    renderSettings();
    refreshProfiles().then(() => {
      if (S.view === 'settings' && settingsPanel === 'cloud') renderSettings();
    });
  }
  if (view === 'library') renderLibrary();
  if (view === 'console') renderConsole();
  if (view === 'home') {
    closePopovers();
    renderHome();
  }
}

function closePopovers({ immediate = false } = {}) {
  for (const id of ['repo-popover', 'quick-popover']) {
    const pop = $(`#${id}`);
    if (!pop || pop.hidden) continue;
    if (immediate) {
      pop.hidden = true;
      pop.classList.remove('closing');
      continue;
    }
    // let the panel shrink away instead of vanishing between frames
    pop.classList.add('closing');
    const done = () => {
      pop.classList.remove('closing');
      pop.hidden = true;
    };
    pop.addEventListener('animationend', done, { once: true });
    setTimeout(done, 200);
  }
  $('#repo-select').classList.remove('open');
  $('#repo-select').setAttribute('aria-expanded', 'false');
  $('#btn-expand').classList.remove('open');
  $('#btn-expand').setAttribute('aria-expanded', 'false');
}

// ──────────────────────────────────────────────────────────────────── home ──
function selectedProject() {
  return S.projects.find((p) => p.repo === S.selectedRepo) || null;
}

function launchAvailability() {
  const project = selectedProject();
  if (!project) return 'none';
  if (!project.deployable) return 'skip';
  if (!S.installed[project.repo]) return 'notDeployed';
  if (!S.settings?.gameExe && !S.settings?.gameDir) return 'noGame';
  if (project.launch?.selfTest) return 'selfTest';
  return 'ready';
}

function renderHome() {
  const project = selectedProject();
  const label = $('#repo-select-label');
  const slot = $('#repo-select-icon');
  if (project) {
    label.textContent = project.repo;
    $('#repo-select').classList.add('has-value');
    const url = iconUrlFor(project);
    if (slot) {
      slot.hidden = !url;
      slot.innerHTML = '';
      if (url) slot.appendChild(el('img', { src: url, alt: '', draggable: 'false' }));
    }
  } else {
    label.textContent = '选择游戏仓库';
    $('#repo-select').classList.remove('has-value');
    if (slot) {
      slot.hidden = true;
      slot.innerHTML = '';
    }
  }

  const avail = launchAvailability();
  const busy = Array.from(S.jobs.values()).some((j) => j.state === 'running' && j.kind === 'launch');
  const [title, sub] = busy ? LAUNCH_TEXT.busy : LAUNCH_TEXT[avail];
  $('#launch-title').textContent = title;
  $('#launch-sub').textContent = sub;
  const launchBtn = $('#btn-launch');
  launchBtn.disabled = avail === 'none' || avail === 'skip';
  launchBtn.classList.toggle('busy', busy);

  // the site news timeline replaces the old account block
  renderNews();

  renderTaskStrip();
}

/** Small square icon for a project: cached site logo / owner avatar, else initial. */
function iconUrlFor(project) {
  const url = S.icons[project.repo] || project.icon || '';
  // The dashboard stores site-relative paths; only data:/https: can be shown here.
  return /^(data:|https:)/i.test(url) ? url : '';
}

function projectIcon(project, cls = 'repo-logo') {
  const initial = (project.repo.split('/')[1] || project.repo).slice(0, 1).toUpperCase();
  const node = el('div', { class: cls }, [initial]);
  const url = iconUrlFor(project);
  if (url) {
    node.textContent = '';
    node.appendChild(el('img', { src: url, alt: '', loading: 'lazy', draggable: 'false' }));
  }
  return node;
}

function repoItem(project) {
  const installed = Boolean(S.installed[project.repo]);
  const tag = installed
    ? el('span', { class: 'repo-item-tag installed', text: '已部署' })
    : project.deployable
    ? el('span', { class: 'repo-item-tag ready', text: '可部署' })
    : el('span', { class: 'repo-item-tag skip', text: '跳过' });
  const logo = projectIcon(project);
  const node = el(
    'div',
    {
      class: `repo-item${project.repo === S.selectedRepo ? ' selected' : ''}${project.deployable ? '' : ' disabled'}`,
      role: 'option',
      onclick: () => selectRepo(project.repo, { close: true }),
    },
    [
      logo,
      el('div', { class: 'repo-item-main' }, [
        el('div', { class: 'repo-item-name', text: project.repo }),
        el('div', {
          class: 'repo-item-desc',
          text: project.deployable
            ? project.title || project.summary || ''
            : `${project.skipReason || '无可部署产物'}`,
        }),
      ]),
      tag,
    ]
  );
  return node;
}

function renderRepoList() {
  const list = $('#repo-list');
  const query = S.repoSearch.trim().toLowerCase();
  const matches = S.projects.filter((p) => {
    if (!query) return true;
    return `${p.repo} ${p.title} ${p.summary} ${p.progress}`.toLowerCase().includes(query);
  });
  // deployable + installed first
  matches.sort((a, b) => {
    const wa = (S.installed[a.repo] ? 0 : a.deployable ? 1 : 2);
    const wb = (S.installed[b.repo] ? 0 : b.deployable ? 1 : 2);
    return wa - wb;
  });
  list.innerHTML = '';
  if (!matches.length) {
    list.appendChild(el('div', { class: 'empty-hint', html: '没有匹配的仓库。<br />试试刷新档案，或在设置里配置云控清单。' }));
  } else {
    let index = 0;
    for (const project of matches.slice(0, 200)) {
      const node = repoItem(project);
      // stagger only the first screenful; later rows would animate off-screen
      if (index < 14) node.style.setProperty('--i', String(index));
      index += 1;
      list.appendChild(node);
    }
  }
  const deployable = S.projects.filter((p) => p.deployable).length;
  const installedCount = Object.keys(S.installed).length;
  $('#repo-popover-foot').innerHTML = '';
  $('#repo-popover-foot').appendChild(
    el('span', { text: `档案 ${S.projects.length} 个 · 可部署 ${deployable} 个 · 已部署 ${installedCount} 个` })
  );
  $('#repo-popover-foot').appendChild(
    el('span', { text: S.state?.dashboard?.generatedAt ? `更新于 ${relTime(S.state.dashboard.generatedAt)}` : '离线清单' })
  );
}

function selectRepo(repo, { close = false } = {}) {
  S.selectedRepo = repo;
  api.settings.save({ ui: { selectedRepo: repo } });
  if (close) closePopovers();
  renderHome();
  renderRepoList();
  renderQuickParams();
  if (S.view === 'library') renderLibrary();
  // The precompile panel reads its cache variable / precompile command from the
  // per-repo info payload, so a repo switch has to refetch it before the
  // settings page redraws — otherwise it keeps showing the previous port.
  const showingPrecompile = S.view === 'settings' && settingsPanel === 'precompile';
  S.precompileInfo = null;
  if (showingPrecompile) renderSettings();
  refreshPrecompileInfo().then(() => {
    if (S.view === 'settings' && settingsPanel === 'precompile') renderSettings();
  });
}

function toggleRepoPopover() {
  const pop = $('#repo-popover');
  const willOpen = pop.hidden;
  closePopovers({ immediate: true });
  if (!willOpen) return;
  pop.hidden = false;
  $('#repo-select').classList.add('open');
  $('#repo-select').setAttribute('aria-expanded', 'true');
  $('#quick-popover').hidden = true;
  renderRepoList();
  setTimeout(() => $('#repo-search').focus(), 30);
}

// ─────────────────────────────────────────────────────── quick parameters ──
function renderQuickParams() {
  const body = $('#quick-body');
  if (!body) return;
  const p = S.settings?.params || {};
  const project = selectedProject();
  body.innerHTML = '';

  const add = (label, control, hint) => {
    const row = el('div', { class: 'field' }, [el('div', {}, [el('div', { class: 'field-label', text: label }), hint ? el('div', { class: 'field-hint', text: hint }) : null]), control]);
    body.appendChild(row);
  };

  const select = (options, value, onChange) => {
    const node = el('select', { class: 'select' });
    for (const [val, text] of options) {
      const opt = el('option', { value: val, text });
      if (String(value) === String(val)) opt.selected = true;
      node.appendChild(opt);
    }
    node.addEventListener('change', () => onChange(node.value));
    return node;
  };

  const toggle = (on, onChange) => {
    const node = el('button', { class: `switch${on ? ' on' : ''}`, type: 'button' });
    node.addEventListener('click', () => {
      const next = !node.classList.contains('on');
      node.classList.toggle('on', next);
      onChange(next);
    });
    return node;
  };

  add(
    '分辨率档',
    select(
      [
        ['1440', '1440p（默认）'],
        ['1080to1440', '1080p 上采样到 1440p'],
        ['4k', '4K'],
      ],
      p.res,
      (v) => saveParams({ res: v })
    ),
    '输出与场景尺寸'
  );
  add(
    'DLSS',
    select(
      [
        ['off', '关闭'],
        ['dlaa', 'DLAA'],
        ['quality', '质量'],
        ['balanced', '平衡'],
        ['performance', '性能'],
        ['ultraperformance', '极致性能'],
      ],
      p.dlss,
      (v) => saveParams({ dlss: v })
    )
  );
  add(
    '帧生成',
    select(
      [
        [0, '关闭'],
        [2, '2X'],
        [3, '3X'],
        [4, '4X'],
        [5, '5X'],
        [6, '6X'],
      ],
      p.framegen,
      (v) => saveParams({ framegen: Number(v) })
    ),
    '每渲染一帧显示几帧'
  );
  add(
    '帧生成方式',
    select(
      [
        ['auto', '自动'],
        ['dlss', 'DLSS FG'],
        ['fsr', 'FSR 3'],
        ['fsr4', 'FSR 4（实验）'],
      ],
      p.fgType,
      (v) => saveParams({ fgType: v })
    )
  );
  add(
    '帧率上限',
    select(
      [
        [30, '30 FPS'],
        [60, '60 FPS'],
        [120, '120 FPS'],
        [1000, '不限制'],
      ],
      p.fps,
      (v) => saveParams({ fps: Number(v) })
    )
  );
  add('Series S 档', toggle(Boolean(p.seriesS), (v) => saveParams({ seriesS: v })), '1280×720 内部渲染，更流畅，内存占用更小');
  add('预编译后再启动', toggle(Boolean(S.settings?.precompile?.onLaunch), (v) => savePrefs({ precompile: { onLaunch: v } })), '启动前先跑一遍着色器预热');

  if (project && !project.deployable) {
    body.appendChild(el('div', { class: 'hint-box', text: project.skipReason || '该仓库没有可部署的构建产物，已跳过。' }));
  }
  if (!project) {
    body.appendChild(el('div', { class: 'hint-box', text: '先在左侧选择一个仓库，这里的参数会应用到它的启动命令。' }));
  }
}

function saveParams(patch) {
  S.settings.params = { ...S.settings.params, ...patch };
  api.settings.save({ params: patch }).then((res) => {
    if (res?.ok) {
      S.settings = res.settings;
      S.state = res.state;
    }
  });
}

function savePrefs(patch) {
  S.settings = deepMergeLocal(S.settings, patch);
  api.settings.save(patch).then((res) => {
    if (res?.ok) {
      S.settings = res.settings;
      S.state = res.state;
      if (S.view === 'settings') renderSettings();
    }
  });
}

function deepMergeLocal(base, patch) {
  if (!base || typeof base !== 'object') return patch;
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? deepMergeLocal(base[k] || {}, v) : v;
  }
  return out;
}

// ────────────────────────────────────────────────────────────── task strip ──
function currentJob() {
  const running = Array.from(S.jobs.values()).filter((j) => j.state === 'running');
  if (!running.length) return null;
  const pref = running.find((j) => j.id === S.activeJobId);
  return pref || running[running.length - 1];
}

function renderTaskStrip() {
  const job = currentJob();
  const strip = $('#task-strip');
  if (!job) {
    strip.hidden = true;
    return;
  }
  strip.hidden = false;
  const phase = job.progress?.phase || '';
  $('#task-strip-label').textContent = `${job.label}${phase ? ` · ${phase}` : ''}`;
  $('#task-strip-fill').style.width = `${job.progress?.percent || 0}%`;
  $('#task-strip-detail').textContent = job.progress?.detail || `${job.progress?.percent || 0}%`;
}

// ─────────────────────────────────────────────────────────────── library ──
function renderLibrary() {
  const grid = $('#library-grid');
  const query = S.search.trim().toLowerCase();
  let list = S.projects.filter((p) => {
    if (S.filter === 'deployable' && !p.deployable) return false;
    if (S.filter === 'skip' && p.deployable) return false;
    if (!query) return true;
    return `${p.repo} ${p.title} ${p.summary} ${p.progress} ${(p.tags || []).join(' ')}`.toLowerCase().includes(query);
  });
  $('#library-sub').textContent =
    `来自 vi.ramirinko.top 的工程档案：共 ${S.projects.length} 个仓库，其中 ${S.projects.filter((p) => p.deployable).length} 个有可直接部署的发布产物，其余自动跳过。`;
  grid.innerHTML = '';
  if (!list.length) {
    grid.appendChild(el('div', { class: 'empty-hint', html: '没有匹配的仓库。<br />点「刷新档案」从云端重新拉取。' }));
    return;
  }
  let cardIndex = 0;
  for (const project of list) {
    const installed = S.installed[project.repo];
    const chips = [
      el('span', { class: `chip ${project.deployable ? 'ok' : 'skip'}`, text: project.deployable ? '可部署' : '跳过' }),
      el('span', { class: 'chip', text: project.statusLabel || project.status }),
      project.familyLabel ? el('span', { class: 'chip', text: project.familyLabel }) : null,
      installed ? el('span', { class: 'chip warn', text: `已部署 ${installed.version || ''}` }) : null,
      project.github?.stars ? el('span', { class: 'chip', text: `★ ${project.github.stars}` }) : null,
    ].filter(Boolean);
    const actions = [];
    if (project.deployable) {
      actions.push(
        el('button', {
          class: 'btn-primary',
          text: installed ? '重新部署' : '一键部署',
          onclick: () => startDeploy(project.repo),
        })
      );
      if (installed) {
        actions.push(
          el('button', { class: 'ghost-btn', text: '启动', onclick: () => { selectRepo(project.repo); startLaunch(); } }),
          el('button', { class: 'ghost-btn', text: '预编译', onclick: () => startPrecompile(project.repo) })
        );
      }
    }
    actions.push(
      el('button', {
        class: 'ghost-btn',
        text: '仓库页',
        onclick: () => api.shell.openExternal({ url: project.url }),
      })
    );
    const card = el('div', { class: `repo-card${project.deployable ? '' : ' off'}` }, [
        el('div', { class: 'repo-card-head' }, [
          projectIcon(project, 'repo-card-icon'),
          el('div', { class: 'repo-card-top' }, [
            el('div', { class: 'repo-card-title', text: project.title || project.repo }),
            el('span', { class: `chip ${project.deployable ? 'ok' : 'skip'}`, text: project.deployable ? '可部署' : '跳过' }),
          ]),
        ]),
        el('div', { class: 'repo-card-repo', text: project.repo }),
        el('div', { class: 'repo-card-desc', text: project.deployable ? project.summary || project.progress : project.skipReason || '无发布产物' }),
        el('div', { class: 'repo-card-meta' }, chips),
        el('div', { class: 'repo-card-actions' }, actions),
      ]);
    // stagger the first two rows only: cards further down are off-screen anyway
    if (cardIndex < 12) card.style.setProperty('--i', String(cardIndex));
    cardIndex += 1;
    grid.appendChild(card);
  }
}

// ─────────────────────────────────────────────────────────── appearance ──
/** Which CSS custom properties the palette touches, in theme.js order. */
const THEME_VARS = [
  ['--pink', 'primary'],
  ['--pink-rgb', 'primaryRgb'],
  ['--pink-hover', 'hover'],
  ['--pink-hover-rgb', 'hoverRgb'],
  ['--pink-active', 'active'],
  ['--pink-soft', 'soft'],
  ['--pink-line', 'line'],
  ['--bg', 'bg'],
  ['--bg-rgb', 'bgRgb'],
  ['--titlebar', 'titlebar'],
  ['--titlebar-rgb', 'titlebarRgb'],
  ['--surface', 'surface'],
  ['--surface-rgb', 'surfaceRgb'],
  ['--surface-2', 'surface2'],
  ['--tint-weak', 'tintWeak'],
  ['--hairline', 'hairline'],
  ['--plum', 'plum'],
  ['--plum-rgb', 'plumRgb'],
  ['--plum-soft', 'plumSoft'],
  ['--ink', 'ink'],
  ['--ink-rgb', 'inkRgb'],
  ['--ink-soft', 'inkSoft'],
  ['--accent-ink', 'accentInk'],
  ['--shadow-rgb', 'shadowRgb'],
];

/** '#rrggbb' -> 'r, g, b' for rgba(var(--x-rgb), a) usage. */
function rgbTriplet(hex) {
  const raw = String(hex || '').replace('#', '');
  if (raw.length !== 6) return '0, 0, 0';
  const num = parseInt(raw, 16);
  if (!Number.isFinite(num)) return '0, 0, 0';
  return `${(num >> 16) & 255}, ${(num >> 8) & 255}, ${num & 255}`;
}

/**
 * Paint the accent palette. theme.js already returns final hex values; this
 * only expands them into the channel variables rgba() needs and writes them
 * onto <html>, so every var(--pink) in the stylesheet follows along.
 */
function applyTheme(theme) {
  if (!theme || !theme.primary) return;
  const vars = {
    ...theme,
    primaryRgb: rgbTriplet(theme.primary),
    hoverRgb: rgbTriplet(theme.hover),
    bgRgb: rgbTriplet(theme.bg),
    titlebarRgb: rgbTriplet(theme.titlebar),
    surfaceRgb: rgbTriplet(theme.surface),
    plumRgb: rgbTriplet(theme.plum),
    inkRgb: rgbTriplet(theme.ink),
    shadowRgb: rgbTriplet(theme.ink),
    surface2: theme.surfaceHover,
    tintWeak: theme.soft,
    hairline: theme.line,
    accentInk: theme.plum,
  };
  const root = document.documentElement;
  for (const [name, key] of THEME_VARS) {
    const value = vars[key];
    if (value) root.style.setProperty(name, value);
  }
  // The primary button is painted with the accent colour, which is whatever the
  // wallpaper is mostly made of. Pick the label colour from that accent's
  // luminance so a deep blue wallpaper gets white type and a pale one dark type.
  const accentLum = typeof theme.luminance === 'number' ? theme.luminance : 0.5;
  root.style.setProperty('--launch-ink', accentLum > 0.62 ? '#2b1a24' : '#ffffff');
  root.dataset.themeSource = theme.source || 'auto';
}

/** Push wallpaper + glass classes onto <body> and paint the background layer. */
function applyAppearance() {
  const wp = S.settings?.wallpaper || {};
  const info = S.state?.wallpaper || {};
  const body = document.body;
  const image = $('#wallpaper-image');
  const video = $('#wallpaper-video');
  const scene = $('#wallpaper-scene');
  const enabled = Boolean(wp.enabled && info.enabled && (info.url || info.sceneUrl));
  const isVideo = enabled && info.kind === 'video' && info.source === 'we';
  // Scene / web projects have no media file: webwallgl paints them frame by
  // frame inside the offscreen iframe, so the still layer is unused.
  const isScene = enabled && info.source === 'we' && Boolean(info.sceneUrl) &&
    (info.kind === 'scene' || info.kind === 'web');
  body.classList.toggle('has-wallpaper', enabled);
  body.classList.toggle('glass', Boolean(wp.glass !== false));

  if (image) {
    // A video or scene wallpaper owns the background; the still layer is only
    // used for custom images and fallback previews.
    image.style.backgroundImage = enabled && !isVideo && !isScene ? `url("${info.url}")` : '';
    image.style.filter = wp.blur ? `blur(${wp.blur}px)` : '';
    image.style.opacity = enabled && !isVideo && !isScene ? '1' : '0';
  }

  if (scene) {
    const wanted = isScene ? info.sceneUrl : '';
    if (scene.dataset.src !== wanted) {
      scene.dataset.src = wanted;
      if (wanted) {
        scene.src = wanted;
        scene.hidden = false;
      } else {
        scene.hidden = true;
        scene.src = 'about:blank';
      }
    }
    scene.style.filter = wp.blur ? `blur(${wp.blur}px)` : '';
  }

  // A scene that fails to load (missing shaders, unsupported feature) reports
  // back here; fall back to the project's preview image instead of a blank wall.
  if (!window.__sceneErrorBound) {
    window.__sceneErrorBound = true;
    window.addEventListener('message', (event) => {
      const data = event.data;
      if (!data || data.type !== 'launcher-scene-error') return;
      const fallback = S.state?.wallpaper?.previewUrl || '';
      const img = $('#wallpaper-image');
      const frame = $('#wallpaper-scene');
      if (frame) {
        frame.hidden = true;
        frame.src = 'about:blank';
        frame.dataset.src = '';
      }
      if (img && fallback) {
        img.style.backgroundImage = `url("${fallback}")`;
        img.style.opacity = '1';
      }
      document.body.classList.add('has-wallpaper');
      toast(`这张场景壁纸渲染失败，已改用预览图：${data.message || '未知原因'}`, 'warn');
    });

    // A scene renders on the GPU every frame, so stop it while the window is
    // hidden or minimised instead of burning power behind the desktop.
    document.addEventListener('visibilitychange', () => {
      const frame = $('#wallpaper-scene');
      if (!frame || !frame.contentWindow) return;
      const paused = document.visibilityState === 'hidden';
      frame.contentWindow.postMessage({ type: 'launcher-scene-control', action: paused ? 'pause' : 'resume' }, '*');
    });
  }

  if (video) {
    const wanted = isVideo ? info.url : '';
    if (video.dataset.src !== wanted) {
      video.dataset.src = wanted;
      if (wanted) {
        video.src = wanted;
        video.hidden = false;
        const play = () => {
          const p = video.play();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        };
        if (video.readyState >= 2) play();
        else video.addEventListener('canplay', play, { once: true });
      } else {
        video.pause();
        video.removeAttribute('src');
        video.load();
        video.hidden = true;
      }
    }
    video.style.filter = wp.blur ? `blur(${wp.blur}px)` : '';
  }

  const scrim = $('#wallpaper-scrim');
  if (scrim) {
    const dim = Math.min(100, Math.max(0, Number(wp.dim ?? 38)));
    // Interpolate the wash continuously instead of flipping light/dark at a
    // threshold: the old `dim >= 55` branch made the whole page jump.
    const alpha = Math.min(0.92, dim / 100);
    const dark = Math.min(1, Math.max(0, (dim - 34) / 42));
    const wash = (light, darkColor) => Math.round(light + (darkColor - light) * dark);
    const r = wash(255, 24);
    const g = wash(247, 16);
    const b = wash(250, 22);
    scrim.style.background =
      `linear-gradient(180deg, rgba(${r},${g},${b},${(alpha * 0.72).toFixed(3)}), rgba(${r},${g},${b},${alpha.toFixed(3)}))`;
    // The dark palette only makes sense while a wallpaper is actually behind
    // the UI; with no wallpaper the scrim is invisible and the light palette
    // must stay in charge. The threshold sits a bit below the halfway point so
    // the swap happens while the scrim is already deep enough to justify it —
    // and `body.has-wallpaper` transitions the affected colours, so the switch
    // reads as a fade instead of a hard flip at one slider notch.
    body.classList.toggle('wallpaper-dark', enabled && dark > 0.5);
    body.style.setProperty('--scrim-alpha', alpha.toFixed(3));
  }
}

// ──────────────────────────────────────────────────────────────── icons ──
/** Merge icons coming from the main process into state and repaint. */
function mergeIcons(map) {
  if (!map) return;
  Object.assign(S.icons, map);
  if (S.view === 'library') renderLibrary();
  if (!$('#repo-popover').hidden) renderRepoList();
  renderHome();
}

async function loadCachedIcons() {
  const res = await api.icons.cached();
  if (res?.ok && res.icons) {
    Object.assign(S.icons, res.icons);
    if (S.view === 'library') renderLibrary();
    renderHome();
  }
}

// ───────────────────────────────────────────────────────────────── news ──
function renderNews() {
  const list = $('#news-list');
  if (!list) return;
  const items = S.news || [];
  if (!items.length) {
    list.innerHTML = '';
    list.appendChild(el('div', { class: 'news-empty', text: '站点暂无新的工程动态。' }));
    return;
  }
  list.innerHTML = '';
  let index = 0;
  for (const item of items.slice(0, 6)) {
    const node = el('div', {
      class: 'news-item',
      title: item.title,
      onclick: () => item.url && api.shell.openExternal({ url: item.url }),
    }, [
      el('span', { class: `news-dot ${item.kind}` }),
      el('div', { class: 'news-body' }, [
        el('div', { class: 'news-line', text: item.title }),
        el('div', { class: 'news-meta' }, [
          el('span', { class: `news-kind ${item.kind}`, text: item.kindLabel || '动态' }),
          item.repo ? el('span', { class: 'news-repo', text: item.repo }) : null,
          el('span', { text: relDay(item.date) }),
        ].filter(Boolean)),
      ]),
    ]);
    // stagger the entrance so the column reads top-down instead of popping
    node.style.setProperty('--i', String(index));
    index += 1;
    list.appendChild(node);
  }
  // always keep the newest entry visible, even after a re-render while focused
  list.scrollTop = 0;
}

function relDay(date) {
  if (!date) return '';
  const stamp = Date.parse(`${date}T00:00:00`);
  if (!Number.isFinite(stamp)) return date;
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const diff = Math.round((start - stamp) / 86400000);
  if (diff <= 0) return '今天';
  if (diff === 1) return '昨天';
  if (diff < 7) return `${diff} 天前`;
  return date.slice(5);
}

// ─────────────────────────────────────────────────────────────── updates ──
function renderUpdateChip() {
  const chip = $('#update-chip');
  if (!chip) return;
  const list = S.updates || [];
  if (!list.length) {
    chip.hidden = true;
    return;
  }
  chip.hidden = false;
  chip.innerHTML = '';
  chip.appendChild(el('span', { class: 'update-dot' }));
  chip.appendChild(el('span', { text: `${list.length} 个端口可更新` }));
  chip.onclick = () => {
    settingsPanel = 'cloud';
    setView('settings');
  };
}

/** Called when the main process finishes a release sweep. */
function applyUpdateResult(result) {
  if (!result) return;
  S.updates = result.updates || [];
  if (S.state) S.state.updates = result;
  renderUpdateChip();
  if (S.view === 'settings' && settingsPanel === 'cloud') renderSettings();
  if (S.updates.length) {
    toastTopLeft(result.summary || `${S.updates.length} 个端口有更新`, 'ok');
  }
}

// ────────────────────────────────────────────────────────────── settings ──
let settingsPanel = 'game';

function renderSettings() {
  const panels = $('#settings-panels');
  const s = S.settings || {};
  panels.innerHTML = '';
  $$('#settings-nav button').forEach((b) => b.classList.toggle('active', b.dataset.panel === settingsPanel));
  const builders = {
    game: panelGame,
    params: panelParams,
    precompile: panelPrecompile,
    appearance: panelAppearance,
    cloud: panelCloud,
    about: panelAbout,
  };
  panels.appendChild((builders[settingsPanel] || panelGame)(s));
  // stagger the panel's blocks so a tab switch reads as content arriving rather
  // than a wall of cards being swapped in
  const active = panels.lastElementChild;
  if (active) {
    active.classList.add('settings-panel');
    Array.from(active.children).forEach((child, index) => {
      if (index < 10) child.style.setProperty('--i', String(index));
    });
  }
}

function card(title, sub, children) {
  return el('div', { class: 'card' }, [
    el('div', { class: 'card-title', text: title }),
    sub ? el('div', { class: 'card-sub', text: sub }) : null,
    ...[].concat(children),
  ]);
}

function row(label, body, note) {
  return el('div', { class: 'row' }, [
    el('div', { class: 'row-label', text: label }),
    el('div', { class: 'row-body' }, [].concat(body)),
    note ? el('div', { class: 'row-note', text: note }) : null,
  ]);
}

function pathRow(value, { empty = '未设置', onPick, onClear, pickLabel = '浏览…' }) {
  const body = [
    el('div', { class: `path-text${value ? '' : ' empty'}`, text: value || empty, title: value || empty }),
    el('button', { class: 'ghost-btn', text: pickLabel, onclick: onPick }),
  ];
  if (value && onClear) body.push(el('button', { class: 'ghost-btn danger', text: '清除', onclick: onClear }));
  return body;
}

function toggle(on, onChange) {
  const node = el('button', { class: `switch${on ? ' on' : ''}`, type: 'button' });
  node.addEventListener('click', () => {
    const next = !node.classList.contains('on');
    node.classList.toggle('on', next);
    onChange(next);
  });
  return node;
}

function selectControl(options, value, onChange, { wide = false } = {}) {
  const node = el('select', { class: `select${wide ? ' wide' : ''}` });
  // A stored value that is not one of the presets (say jobs=2 left over from an
  // older build) must still be shown as itself. Without this the browser falls
  // back to the first option and the panel quietly claims "自动" while the port
  // would be launched with 2 threads.
  const list = [...options];
  const known = list.some(([val]) => String(val) === String(value));
  if (!known && value !== undefined && value !== null && value !== '') {
    list.unshift([value, `${value}（当前值）`]);
  }
  for (const [val, text] of list) {
    const opt = el('option', { value: val, text });
    if (String(value) === String(val)) opt.selected = true;
    node.appendChild(opt);
  }
  node.addEventListener('change', () => onChange(node.value));
  return node;
}

function textControl(value, onInput, { placeholder = '', wide = true } = {}) {
  const node = el('input', { class: `text-input${wide ? ' wide' : ''}`, type: 'text', value: value || '', placeholder, spellcheck: 'false' });
  node.addEventListener('change', () => onInput(node.value.trim()));
  return node;
}

/** Range slider with a live value bubble; reports the numeric value on input. */
function rangeControl(value, min, max, onInput, { step = 1, format = (v) => String(v), onCommit = null } = {}) {
  const label = el('span', { class: 'range-value', text: format(Number(value)) });
  const node = el('input', {
    type: 'range',
    min: String(min),
    max: String(max),
    step: String(step),
    value: String(value),
    class: 'range',
  });
  const paint = () => {
    label.textContent = format(Number(node.value));
    const lo = Number(min);
    const hi = Number(max);
    const pct = hi > lo ? ((Number(node.value) - lo) / (hi - lo)) * 100 : 0;
    node.style.setProperty('--fill', `${pct.toFixed(2)}%`);
  };
  paint();
  node.addEventListener('input', () => {
    paint();
    onInput(Number(node.value));
  });
  // `input` fires once per pixel while dragging; only `change` (pointer up or
  // keyboard commit) persists to disk, which keeps the drag smooth.
  if (onCommit) node.addEventListener('change', () => onCommit(Number(node.value)));
  return el('div', { class: 'range-wrap' }, [node, label]);
}

function panelGame(s) {
  const wrap = el('div', {}, [
    el('h3', { class: 'panel-title', text: '游戏目录' }),
    el('p', {
      class: 'panel-sub',
      text: '指向你自己转储的 GTA VI Xbox Series 版本目录（包含 game_scarlett_master.exe 与 *.rpf）。启动器不会下载、分发任何游戏文件。',
    }),
    card('游戏本体', '启动器只读取目录，不会修改游戏文件。', [
      row('游戏目录', pathRow(s.gameDir, {
        empty: '尚未选择',
        onPick: async () => {
          const res = await api.dialog.pickDirectory({ title: '选择 GTA VI 游戏目录', defaultPath: s.gameDir });
          if (!res?.ok) return;
          const detected = await api.game.detect({ dir: res.path });
          if (!detected?.ok) {
            toast(detected?.error || '该目录内没有找到游戏主程序', 'err');
            savePrefs({ gameDir: res.path, gameExe: '' });
            return;
          }
          S.settings = { ...S.settings, gameDir: detected.dir, gameExe: detected.exe };
          toast(`已识别游戏：${detected.exe.split(/[\\/]/).pop()}`, 'ok');
          refreshState();
        },
        onClear: () => {
          savePrefs({ gameDir: '', gameExe: '' });
          refreshState();
        },
      })),
      row('主程序', [
        el('div', { class: `path-text${s.gameExe ? '' : ' empty'}`, text: s.gameExe || '自动识别（game_scarlett_master.exe）', title: s.gameExe || '' }),
        el('button', {
          class: 'ghost-btn',
          text: '手动选择',
          onclick: async () => {
            const res = await api.dialog.pickFile({ title: '选择游戏主程序', defaultPath: s.gameDir });
            if (!res?.ok) return;
            savePrefs({ gameExe: res.path });
            toast('已更新主程序路径', 'ok');
          },
        }),
      ]),
      row('目录检查', [
        el('button', {
          class: 'ghost-btn',
          text: '自动查找',
          onclick: async () => {
            toast('正在搜索各磁盘上的游戏目录…');
            const res = await api.game.find({ maxDepth: 2 });
            if (!res?.ok) return toast(res?.error || '查找失败', 'err');
            const hits = (res.candidates || []).filter((c) => c.exe);
            if (!hits.length) {
              return toast(res.timedOut ? '搜索超时，请手动选择目录' : '没有找到游戏目录，请手动选择', 'err');
            }
            if (hits.length === 1) {
              const detected = await api.game.detect({ dir: hits[0].dir });
              if (!detected?.ok) return toast(detected?.error || '识别失败', 'err');
              S.settings = { ...S.settings, gameDir: detected.dir, gameExe: detected.exe };
              toast(`已找到并设为游戏目录：${hits[0].dir}`, 'ok');
              return refreshState();
            }
            showCandidatePicker(hits);
          },
        }),
        el('button', {
          class: 'ghost-btn',
          text: '扫描目录',
          onclick: async () => {
            const res = await api.game.scan({ dir: S.settings.gameDir });
            if (!res?.ok) return toast(res?.error || '扫描失败', 'err');
            toast(`找到 ${res.exes.length} 个 exe、${res.rpfCount} 个 rpf（${fmtBytes(res.rpfBytes)}）`);
          },
        }),
        el('button', { class: 'ghost-btn', text: '打开目录', onclick: () => api.shell.showItem({ path: S.settings.gameExe || S.settings.gameDir }) }),
      ]),
    ]),
    card('已部署仓库', '每个仓库一个子目录，可以单独打开或移除。', [
      row('部署根目录', pathRow(s.deployRoot, {
        onPick: async () => {
          const res = await api.dialog.pickDirectory({ title: '选择部署根目录', defaultPath: s.deployRoot });
          if (res?.ok) savePrefs({ deployRoot: res.path });
        },
      })),
      installedSummary(s),
    ]),
    card('数据与日志', '启动器自己的设置、缓存与运行日志都放在这里，删掉缓存不会影响已部署的仓库。', [
      row('数据目录', [
        el('div', { class: 'path-text', text: S.state?.dataDir || '', title: S.state?.dataDir || '' }),
        el('button', { class: 'ghost-btn', text: '打开', onclick: () => api.settings.openDataDir() }),
      ]),
      row('运行日志', [
        el('div', {
          class: 'path-text',
          text: S.state?.paths?.logFile || 'launcher.log',
          title: S.state?.paths?.logFile || '',
        }),
        el('button', { class: 'ghost-btn', text: '打开日志', onclick: () => api.settings.openLog() }),
      ]),
    ]),
  ]);
  return wrap;
}

/** Modal list of candidate game folders found by the drive scan. */
function showCandidatePicker(candidates) {
  const existing = document.querySelector('.modal-backdrop');
  if (existing) existing.remove();
  const list = el('div', { class: 'candidate-list' });
  const close = () => backdrop.remove();
  for (const c of candidates) {
    list.appendChild(
      el('button', {
        class: 'candidate-item',
        type: 'button',
        onclick: async () => {
          const detected = await api.game.detect({ dir: c.dir });
          if (!detected?.ok) return toast(detected?.error || '识别失败', 'err');
          S.settings = { ...S.settings, gameDir: detected.dir, gameExe: detected.exe };
          close();
          toast(`已设为游戏目录：${c.dir}`, 'ok');
          refreshState();
        },
      }, [
        el('div', { class: 'candidate-path', text: c.dir }),
        el('div', { class: 'candidate-meta', text: `${c.exe.split(/[\\/]/).pop()} · ${c.rpfCount} 个 rpf · ${fmtBytes(c.bytes)}` }),
      ])
    );
  }
  const backdrop = el('div', { class: 'modal-backdrop', onclick: (e) => { if (e.target === backdrop) close(); } }, [
    el('div', { class: 'modal' }, [
      el('div', { class: 'modal-title', text: `找到 ${candidates.length} 个可能的游戏目录` }),
      el('div', { class: 'modal-sub', text: '选择包含 game_scarlett_master.exe 与 *.rpf 的那个。' }),
      list,
      el('div', { class: 'modal-foot' }, [el('button', { class: 'ghost-btn', text: '取消', onclick: close })]),
    ]),
  ]);
  document.body.appendChild(backdrop);
}

function installedSummary(s) {
  const entries = Object.values(s.installed || {});
  if (!entries.length) {
    return el('div', { class: 'hint-box', text: '还没有部署任何仓库。回到主页选择一个仓库，或到「仓库档案」里一键部署。' });
  }
  const list = el('div', { class: 'deploy-list' });
  for (const e of entries) {
    const project = S.projects.find((p) => p.repo === e.repo);
    list.appendChild(
      el('div', { class: 'deploy-item' }, [
        el('div', { class: 'deploy-main' }, [
          el('div', { class: 'deploy-head' }, [
            projectIcon(project || { repo: e.repo }, 'deploy-icon'),
            el('span', { class: 'deploy-name', text: e.repo, title: e.repo }),
            el('span', { class: 'chip', text: e.version || '未知版本' }),
            el('span', { class: 'deploy-size', text: fmtBytes(e.sizeBytes) }),
          ]),
          el('div', { class: 'deploy-path', text: e.portDir || '', title: e.portDir || '' }),
        ]),
        el('div', { class: 'deploy-actions' }, [
          el('button', { class: 'ghost-btn', text: '打开', onclick: () => api.deploy.openDir({ repo: e.repo }) }),
          el('button', {
            class: 'ghost-btn danger',
            text: '移除',
            onclick: async () => {
              const res = await api.deploy.remove({ repo: e.repo });
              if (!res?.ok) return toast(res?.error || '移除失败', 'err');
              S.installed = res.installed || {};
              refreshState();
              renderSettings();
              toast('已移除部署', 'ok');
            },
          }),
        ]),
      ])
    );
  }
  return list;
}

function panelParams(s) {
  const p = s.params || {};
  const project = selectedProject();
  const sets = Array.isArray(p.extraSets) ? p.extraSets.slice() : [];
  // Ports without a --set flag still read plain environment variables (leonida
  // reads every LEONIDA_* knob that way). Tell the user which channel is used
  // instead of silently dropping their switches.
  const envOnly = project?.launch?.supportsSet === false;
  const setExample = envOnly ? 'LEONIDA_DLSS' : 'VICTORY_XXX';

  const renderSets = (container) => {
    container.innerHTML = '';
    if (!sets.length) {
      container.appendChild(el('div', { class: 'field-hint', text: `还没有额外的 ${envOnly ? '环境变量' : 'VICTORY_*'} 开关。` }));
    }
    sets.forEach((item, index) => {
      const name = textControl(item.name, (v) => {
        sets[index] = { ...sets[index], name: v };
        savePrefs({ params: { extraSets: sets } });
      }, { placeholder: setExample, wide: false });
      const value = textControl(item.value, (v) => {
        sets[index] = { ...sets[index], value: v };
        savePrefs({ params: { extraSets: sets } });
      }, { placeholder: '1', wide: false });
      value.style.minWidth = '84px';
      name.style.minWidth = '190px';
      container.appendChild(
        el('div', { class: 'set-row', style: 'margin:5px 0' }, [
          toggle(item.enabled !== false, (on) => {
            sets[index] = { ...sets[index], enabled: on };
            savePrefs({ params: { extraSets: sets } });
          }),
          name,
          el('span', { text: '=', style: 'color:#b1899a' }),
          value,
          el('button', {
            class: 'icon-x',
            text: '×',
            onclick: () => {
              sets.splice(index, 1);
              savePrefs({ params: { extraSets: sets } });
              renderSettings();
            },
          }),
        ])
      );
    });
  };

  const setsBox = el('div', {});
  renderSets(setsBox);

  const extraArgs = Array.isArray(p.extraArgs) ? p.extraArgs : [];
  const argsBox = el('div', {});
  const renderArgs = () => {
    argsBox.innerHTML = '';
    if (!extraArgs.length) argsBox.appendChild(el('div', { class: 'field-hint', text: '没有附加参数。' }));
    extraArgs.forEach((arg, index) => {
      argsBox.appendChild(
        el('div', { class: 'set-row', style: 'margin:5px 0' }, [
          textControl(arg, (v) => {
            extraArgs[index] = v;
            savePrefs({ params: { extraArgs } });
          }, { placeholder: '--flag 或 value', wide: true }),
          el('button', {
            class: 'icon-x',
            text: '×',
            onclick: () => {
              extraArgs.splice(index, 1);
              savePrefs({ params: { extraArgs } });
              renderArgs();
            },
          }),
        ])
      );
    });
  };
  renderArgs();

  const preview = el('pre', {
    class: 'cmd-preview',
    text: '选择仓库后这里会显示实际启动命令',
  });
  const updatePreview = async () => {
    if (!S.selectedRepo) return;
    const res = await api.launch.build({ repo: S.selectedRepo });
    preview.textContent = res?.ok
      ? `${res.exe}\n${res.args.join(' ')}${Object.keys(res.env || {}).length ? `\n\n${Object.entries(res.env).map(([k, v]) => `${k}=${v}`).join('\n')}` : ''}`
      : `无法生成命令：${res?.error || '未知错误'}`;
  };
  setTimeout(updatePreview, 0);

  const caveat = String(project?.launch?.notes || '').includes('注意：')
    ? String(project.launch.notes).split('注意：')[1].trim()
    : '';

  return el('div', {}, [
    el('h3', { class: 'panel-title', text: '启动参数' }),
    el('p', {
      class: 'panel-sub',
      text: project?.launch?.envParams && Object.keys(project.launch.envParams).length
        ? '这些参数会在每次启动时拼成端口程序的命令行开关或环境变量；VIctory 家族用 --res/--dlss/--framegen，leonida 这类端口则改写成 LEONIDA_* 环境变量。'
        : '这些参数在每次启动时拼接到端口程序的命令行；VIctory 家族使用 --res/--dlss/--framegen 等开关，其他端口按适配清单里的模板展开。',
    }),
    caveat
      ? el('div', { class: 'hint-box', style: 'margin-bottom:12px', text: `注意：${caveat}` })
      : null,
    card('画面与帧率', '参数会覆盖端口自身的默认值。', [
      el('div', { class: 'param-grid' }, [
        row('分辨率档', selectControl([
          ['1440', '1440p'],
          ['1080to1440', '1080p→1440p'],
          ['4k', '4K'],
        ], p.res, (v) => { saveParams({ res: v }); updatePreview(); })),
        row('DLSS', selectControl([
          ['off', '关闭'],
          ['dlaa', 'DLAA'],
          ['quality', '质量'],
          ['balanced', '平衡'],
          ['performance', '性能'],
          ['ultraperformance', '极致性能'],
        ], p.dlss, (v) => { saveParams({ dlss: v }); updatePreview(); })),
        row('帧生成', selectControl([
          [0, '关闭'],
          [2, '2X'],
          [3, '3X'],
          [4, '4X'],
          [5, '5X'],
          [6, '6X'],
        ], p.framegen, (v) => { saveParams({ framegen: Number(v) }); updatePreview(); })),
        row('帧生成方式', selectControl([
          ['auto', '自动'],
          ['dlss', 'DLSS FG'],
          ['fsr', 'FSR 3'],
          ['fsr4', 'FSR 4（实验）'],
        ], p.fgType, (v) => { saveParams({ fgType: v }); updatePreview(); })),
        row('帧率上限', selectControl([
          [30, '30'],
          [60, '60'],
          [120, '120'],
          [1000, '不限制'],
        ], p.fps, (v) => { saveParams({ fps: Number(v) }); updatePreview(); })),
        row('Series S 档', toggle(Boolean(p.seriesS), (v) => { saveParams({ seriesS: v }); updatePreview(); }), 'Series X 档需要更大的模拟内存池；内存不足时启动器会自动改用这一档重试一次'),
      ]),
    ]),
    card(envOnly ? '高级开关（环境变量 NAME=VALUE）' : '高级开关（--set NAME=VALUE）', envOnly
      ? '该端口不认 --set，这些开关会作为同名环境变量传给端口程序（例如 LEONIDA_DLSS、LEONIDA_TEXTURE_ROOM_PERCENT）。'
      : '适合写 VICTORY_CARD_BUFFERS_MB、VICTORY_TEXTURE_ROOM_PERCENT 这类环境式开关。', [
      setsBox,
      el('button', {
        class: 'ghost-btn',
        text: '+ 添加开关',
        onclick: () => {
          sets.push({ name: '', value: '1', enabled: true });
          savePrefs({ params: { extraSets: sets } });
          renderSets(setsBox);
        },
      }),
    ]),
    card('附加命令行参数', '原样追加到命令行末尾。', [
      argsBox,
      el('button', {
        class: 'ghost-btn',
        text: '+ 添加参数',
        onclick: () => {
          extraArgs.push('');
          savePrefs({ params: { extraArgs } });
          renderArgs();
        },
      }),
    ]),
    card('启动方式', '有些仓库下载下来是图形启动器，真正的引擎在它旁边；打开静默启动后，启动器会直接调用引擎，不再先弹一个窗口。', [
      row('优先静默启动', toggle(s.launch?.silent !== false, (v) => savePrefs({ launch: { silent: v } })), '关掉后总是使用仓库自带的启动器界面。'),
      silentLaunchRow(project),
    ]),
    card('启动命令预览', project ? `当前仓库：${project.repo}` : '尚未选择仓库', [preview]),
    card('clone 目录', '少数端口（AnyXboxX）只发布启动器外壳，必须放在自己的源码仓库里才能工作。', [cloneRow(project)]),
  ]);
}
/**
 * Show what the silent-launch detector found for the selected port and let the
 * user override the entry point by hand.
 */
function silentLaunchRow(project) {
  const box = el('div', { class: 'silent-box' });
  if (!project) {
    box.appendChild(el('div', { class: 'field-hint', text: '选择仓库后可以探测静默启动入口。' }));
    return box;
  }
  const status = el('div', { class: 'panel-note', text: '正在探测…' });
  const detail = el('div', { class: 'silent-detail' });
  const load = async () => {
    if (!S.installed[project.repo]) {
      status.textContent = '该仓库尚未部署，部署后可以探测静默入口。';
      return;
    }
    status.textContent = '正在探测静默入口…';
    const res = await api.launch.silentPlan({ repo: project.repo });
    detail.innerHTML = '';
    if (!res?.ok) {
      status.textContent = res?.error || '探测失败';
      return;
    }
    const plan = res.plan || {};
    if (plan.ok) {
      status.textContent = '已找到可以无窗口运行的入口。';
      detail.appendChild(el('code', { class: 'silent-code', text: `${plan.exe} ${(plan.args || []).join(' ')}` }));
      if (plan.note) detail.appendChild(el('div', { class: 'field-hint', text: plan.note }));
    } else {
      status.textContent = `没有找到静默入口：${plan.reason || '未知原因'}。启动时会使用仓库自带的图形界面。`;
    }
  };
  setTimeout(load, 0);
  box.appendChild(status);
  box.appendChild(detail);
  box.appendChild(
    el('div', { class: 'wp-actions' }, [
      el('button', { class: 'ghost-btn', text: '重新探测', onclick: load }),
      el('button', {
        class: 'ghost-btn',
        text: '手动指定',
        onclick: async () => {
          const res = await api.dialog.pickFile({ title: `选择 ${project.repo} 的可执行文件`, defaultPath: S.installed[project.repo]?.portDir });
          if (!res?.ok || !res.path) return;
          const portDir = S.installed[project.repo]?.portDir || '';
          const rel = portDir ? res.path.replace(portDir, '').replace(/^[\\/]+/, '').replace(/\\/g, '/') : res.path;
          const saved = await api.launch.setSilent({ repo: project.repo, exe: rel, argsTemplate: ['{gameExe}'] });
          if (!saved?.ok) return toast(saved?.error || '保存失败', 'err');
          S.settings = saved.settings;
          toast(`已指定静默入口：${rel}`, 'ok');
          load();
        },
      }),
      el('button', {
        class: 'ghost-btn',
        text: '清除指定',
        onclick: async () => {
          const saved = await api.launch.setSilent({ repo: project.repo, exe: '' });
          if (!saved?.ok) return toast(saved?.error || '保存失败', 'err');
          S.settings = saved.settings;
          toast('已恢复自动探测', 'ok');
          load();
        },
      }),
    ])
  );
  return box;
}

/**
 * Ports that ship only a shell (AnyXboxX publishes one launcher exe) expect to
 * sit inside their own source checkout. Show where that checkout is, let the
 * user pick the folder or unpack an archive, and stay invisible otherwise.
 */
function cloneRow(project) {
  const box = el('div', { class: 'silent-box' });
  if (!project) {
    box.appendChild(el('div', { class: 'field-hint', text: '选择仓库后可以配置 clone 目录。' }));
    return box;
  }
  const status = el('div', { class: 'panel-note', text: '正在检查…' });
  const detail = el('div', { class: 'silent-detail' });
  const actions = el('div', { class: 'wp-actions' });
  let requirement = null;

  const load = async () => {
    const res = await api.clone.status({ repo: project.repo });
    detail.innerHTML = '';
    actions.innerHTML = '';
    const info = res?.clone || {};
    if (!info.needed) {
      status.textContent = '该仓库自带完整程序，不需要 clone 目录。';
      return;
    }
    requirement = info;
    if (info.ok) {
      status.textContent = `${info.label} 已就绪（来源：${info.source === 'settings' ? '手动指定' : info.source === 'managed' ? '解压的压缩包' : '端口目录'}）。`;
      detail.appendChild(el('code', { class: 'silent-code', text: info.dir }));
      detail.appendChild(el('div', { class: 'field-hint', text: `启动时会通过 ${info.env} 把这个目录告诉端口程序。` }));
      if (info.engine?.ok) {
        detail.appendChild(
          el('div', { class: 'field-hint', text: '这个 clone 里已经有编译好的引擎，启动时会直接运行它，不用再点外壳里的 PLAY。' })
        );
        detail.appendChild(el('code', { class: 'silent-code', text: info.engine.exe }));
      } else if (info.engine?.reason) {
        detail.appendChild(el('div', { class: 'field-hint', text: info.engine.reason }));
      }
    } else {
      status.textContent = `还没有 ${info.label}：该端口只发布了启动器外壳，需要一个 clone 目录才能启动。`;
      if (info.notes) detail.appendChild(el('div', { class: 'field-hint', text: info.notes }));
      detail.appendChild(el('div', { class: 'field-hint', text: `判定标志：目录里存在 ${info.marker}` }));
    }
    actions.appendChild(
      el('button', {
        class: 'ghost-btn',
        text: info.ok ? '换一个目录' : '选择文件夹',
        onclick: async () => {
          const picked = await api.clone.pick({ repo: project.repo });
          if (!picked?.ok) {
            if (!picked?.canceled) toast(picked?.error || '选择失败', 'err');
            return;
          }
          toast('clone 目录已记录', 'ok');
          load();
        },
      })
    );
    actions.appendChild(
      el('button', {
        class: 'ghost-btn',
        text: '从 zip 解压',
        onclick: async () => {
          const res2 = await api.clone.extract({ repo: project.repo });
          if (!res2?.ok) {
            if (!res2?.canceled) toast(res2?.error || '解压失败', 'err');
            return;
          }
          toast('解压完成，clone 已就绪', 'ok');
          load();
        },
      })
    );
    if (info.ok || info.picked) {
      actions.appendChild(
        el('button', {
          class: 'ghost-btn',
          text: '清除',
          onclick: async () => {
            await api.clone.clear({ repo: project.repo });
            toast('已清除 clone 目录', 'ok');
            load();
          },
        })
      );
    }
  };
  setTimeout(load, 0);
  box.appendChild(status);
  box.appendChild(detail);
  box.appendChild(actions);
  return box;
}

function panelPrecompile(s) {
  const pre = s.precompile || {};
  const info = S.precompileInfo || {};
  const cacheDir = info.cacheDir || pre.cacheDir || '';
  const support = info.supported;
  const preload = info.preload || null;
  const cacheVars = (preload?.cacheEnvKeys || []).join(' / ') || 'VICTORY_CACHE_DIR';
  const supportsMode = preload ? preload.supportsMode !== false : true;
  const modeText = pre.mode === 'used' ? '只预热用过的管线' : pre.mode === 'all' ? '预热全部已知管线' : '自动';

  return el('div', {}, [
    el('h3', { class: 'panel-title', text: '预编译与缓存' }),
    el('p', {
      class: 'panel-sub',
      text: '预编译会把游戏用到的着色器与管线提前翻译并写进缓存目录；启动时通过缓存环境变量指向同一个目录，游戏就不必在第一次看到画面时现场编译。',
    }),
    card('预编译', preload?.exe ? `当前端口用 ${preload.exe.split(/[\\/]/).pop()} 完成这一步。` : '当前端口没有预编译步骤。', [
      row('启动前预编译', toggle(Boolean(pre.onLaunch), (v) => savePrefs({ precompile: { onLaunch: v } })), '打开后每次点「启动游戏」会先跑一遍预热，完成后再启动。'),
      row('缓存位置', selectControl([
        ['shared', '所有端口共用一个目录'],
        ['perPort', '每个端口一个子目录'],
      ], pre.cacheMode, (v) => { savePrefs({ precompile: { cacheMode: v } }); refreshPrecompileInfo(); }), '端口之间着色器格式不一定相同；共用目录省空间，独立目录更安全。'),
      row('缓存目录', pathRow(cacheDir, {
        empty: '默认：<数据目录>/cache',
        onPick: async () => {
          const res = await api.dialog.pickDirectory({ title: '选择着色器缓存目录', defaultPath: cacheDir });
          if (res?.ok) {
            savePrefs({ precompile: { cacheDir: res.path } });
            refreshPrecompileInfo();
          }
        },
        onClear: () => {
          savePrefs({ precompile: { cacheDir: '' } });
          refreshPrecompileInfo();
        },
      }), `可以指向另一块 SSD 上的文件夹，启动时作为 ${cacheVars} 传给端口程序。`),
      row('预编译线程', selectControl([
        [0, '自动（用满核心）'],
        [4, '4'],
        [8, '8'],
        [12, '12'],
        [16, '16'],
        [24, '24'],
      ], pre.jobs, (v) => savePrefs({ precompile: { jobs: Number(v) } })), '线程越多越快，但会占满 CPU；建议留一半核心给系统。'),
      supportsMode
        ? row('预热范围', selectControl([
            ['auto', '自动（优先已用管线）'],
            ['used', '只预热用过的管线'],
            ['all', '预热全部已知管线'],
          ], pre.mode, (v) => savePrefs({ precompile: { mode: v } })))
        : row('预热范围', el('div', { class: 'path-text', text: '该端口只有全量预热（无法选择范围）' }), `当前模式：${modeText}`),
      row('额外参数', textControl((pre.extraArgs || []).join(' '), (v) => savePrefs({ precompile: { extraArgs: v ? v.split(/\s+/) : [] } }), { placeholder: '例如 --all（重复的开关会自动去掉）' })),
      row('操作', [
        el('button', { class: 'btn-primary', text: '立即预编译', onclick: () => startPrecompile() }),
        el('button', { class: 'ghost-btn', text: '清空缓存', onclick: () => clearCache() }),
        el('button', { class: 'ghost-btn', text: '打开缓存目录', onclick: () => api.shell.showItem({ path: cacheDir }) }),
      ]),
    ]),
    card('缓存状态', support === false ? info.reason || '当前端口没有预编译步骤' : '缓存会随端口程序或驱动更新而失效，重新预编译即可。', [
      el('div', { class: 'kv' }, [
        el('dt', { text: '缓存目录' }),
        el('dd', { text: cacheDir || '—' }),
        el('dt', { text: '占用' }),
        el('dd', { text: fmtBytes(info.cacheBytes || 0) }),
        el('dt', { text: '模式' }),
        el('dd', { text: pre.cacheMode === 'perPort' ? '每端口独立' : '共享' }),
        el('dt', { text: '缓存变量' }),
        el('dd', { text: cacheVars }),
        el('dt', { text: '最近预编译' }),
        el('dd', { text: fmtTime(s.stats?.lastPrecompileAt) }),
        el('dt', { text: '预编译命令' }),
        el('dd', {
          // Prefer the server-side expansion: it is what actually runs, with the
          // game directory, thread count and flags already resolved.
          text: info.command || (preload?.exe ? `${preload.exe.split(/[\\/]/).pop()} ${(preload.argsTemplate || []).join(' ')}` : '—'),
        }),
      ]),
      preload?.notes ? el('div', { class: 'hint-box', text: preload.notes }) : null,
      el('div', {
        class: 'hint-box',
        html:
          '提示：第一次预编译可能需要几分钟到几十分钟（取决于显卡与 CPU）。完成后把 <code>precompile.onLaunch</code> 关掉即可，缓存会一直复用；换端口版本或驱动后清空缓存再预编译一次。',
      }),
    ]),
  ]);
}

function updateCard(s) {
  const cfg = s.updates || {};
  const last = S.state?.updates || cfg.lastResult || null;
  const list = (last?.updates || []).filter((u) => u && u.repo);
  const body = [];
  if (!last) {
    body.push(el('p', { class: 'panel-note', text: '还没有检查过更新。点「立即检查」会对比已部署端口的版本与 GitHub 最新发布。' }));
  } else if (!list.length) {
    body.push(el('p', { class: 'panel-note', text: `所有已部署端口都是最新版本（检查于 ${fmtTime(last.checkedAt)}）。` }));
  } else {
    list.forEach((u) => {
      body.push(el('div', { class: 'update-row' }, [
        el('div', { class: 'update-row-main' }, [
          el('div', { class: 'update-row-name', text: u.repo }),
          el('div', { class: 'update-row-meta' }, [
            el('span', { class: 'ver-old', text: u.current || '未知' }),
            el('span', { text: '  →  ' }),
            el('span', { class: 'ver-new', text: u.latest || '未知' }),
            el('span', { text: `　${u.reason || '有新版本'}${u.publishedAt ? ` · ${relTime(u.publishedAt)}` : ''}` }),
          ]),
        ]),
        el('button', {
          class: 'btn-primary btn-sm',
          text: '更新',
          onclick: async () => {
            const res = await api.updates.apply({ repo: u.repo });
            if (!res?.ok) return toast(res?.error || '更新失败', 'err');
            toastTopLeft(`开始更新 ${u.repo}`, 'ok');
            bindJob(res.job);
            setView('home');
          },
        }),
      ]));
    });
  }
  return card('可用更新', '定时对比 GitHub 最新发布；也可以在这里手动检查并一键更新。', [
    row('自动检查', toggle(cfg.autoCheck !== false, (on) => savePrefs({ updates: { autoCheck: on } })), '开启后启动器按间隔检查已部署端口的更新。'),
    row('静默更新', toggle(cfg.autoApply === true, (on) => savePrefs({ updates: { autoApply: on } })), '开启后检查到新版本会自动重新部署，完成后在左上角提示。'),
    row('检查间隔', selectControl([
      [15, '15 分钟'],
      [60, '1 小时'],
      [180, '3 小时'],
      [720, '12 小时'],
    ], cfg.intervalMinutes || 60, (v) => savePrefs({ updates: { intervalMinutes: Number(v) } }))),
    row('操作', [
      el('button', {
        class: 'btn-primary',
        text: '立即检查',
        onclick: async () => {
          const res = await api.updates.check({ force: true });
          if (!res?.ok) return toast(res?.error || '检查失败', 'err');
          applyUpdateResult(res);
          renderSettings();
        },
      }),
      el('button', {
        class: 'ghost-btn',
        text: '全部更新',
        onclick: async () => {
          const pending = (S.updates || []).map((u) => u.repo);
          if (!pending.length) return toast('没有待更新的端口', 'ok');
          for (const repo of pending) {
            const res = await api.updates.apply({ repo });
            if (res?.ok && res.job) bindJob(res.job);
          }
          toastTopLeft(`已开始更新 ${pending.length} 个端口`, 'ok');
          setView('home');
        },
      }),
    ]),
    ...body,
  ]);
}

function panelCloud(s) {
  const cloud = s.cloud || {};
  return el('div', {}, [
    el('h3', { class: 'panel-title', text: '云控与适配源' }),
    el('p', {
      class: 'panel-sub',
      text: '仓库档案默认从 vi.ramirinko.top 拉取；适配清单（哪个仓库有发布产物、怎么部署、怎么启动）由内置清单与远程清单合并得到。',
    }),
    updateCard(s),
    card('仓库档案源', '云端拉取失败时自动使用上一次的本地缓存。', [
      row('档案地址', textControl(cloud.dashboardUrl, (v) => savePrefs({ cloud: { dashboardUrl: v } }))),
      row('缓存有效期', selectControl([
        [30, '30 分钟'],
        [60, '1 小时'],
        [360, '6 小时'],
        [1440, '1 天'],
      ], cloud.manifestTtlMinutes, (v) => savePrefs({ cloud: { manifestTtlMinutes: Number(v) } }))),
      row('操作', [
        el('button', {
          class: 'btn-primary',
          text: '立即刷新',
          onclick: async () => {
            const res = await api.cloud.refresh({ force: true });
            if (!res?.ok) return toast(res?.error || '刷新失败', 'err');
            S.projects = res.projects || [];
            toast(`档案已更新：${S.projects.length} 个仓库`, 'ok');
            refreshState();
          },
        }),
        el('button', {
          class: 'ghost-btn',
          text: '查看原始数据',
          onclick: () => api.shell.openExternal({ url: cloud.dashboardUrl }),
        }),
      ]),
    ]),
    card('适配清单', '远程清单与内置清单按仓库名合并，远程优先。', [
      row('清单地址', textControl(cloud.adaptersUrl, (v) => savePrefs({ cloud: { adaptersUrl: v } }), { placeholder: 'https://…/adapters.json（可选）' })),
      row('操作', [
        el('button', {
          class: 'btn-primary',
          text: '加载远程清单',
          onclick: async () => {
            const res = await api.cloud.installAdapters({ url: S.settings.cloud.adaptersUrl });
            if (!res?.ok) return toast(res?.error || '加载失败', 'err');
            S.projects = res.projects || S.projects;
            toast(`已合并远程清单（${res.adapters?.remoteCount || 0} 条）`, 'ok');
            refreshState();
            renderSettings();
          },
        }),
        el('button', {
          class: 'ghost-btn',
          text: '恢复内置清单',
          onclick: async () => {
            const res = await api.cloud.clearAdapters();
            if (res?.ok) {
              S.projects = res.projects || S.projects;
              toast('已恢复内置清单', 'ok');
              refreshState();
              renderSettings();
            }
          },
        }),
      ]),
      el('div', { class: 'kv' }, [
        el('dt', { text: '内置清单' }),
        el('dd', { text: `${S.state?.adapters?.bundledCount || 0} 条${S.state?.adapters?.bundledGeneratedAt ? `（${fmtTime(S.state.adapters.bundledGeneratedAt)}）` : ''}` }),
        el('dt', { text: '远程清单' }),
        el('dd', { text: S.state?.adapters?.remoteCount ? `${S.state.adapters.remoteCount} 条` : '未加载' }),
        el('dt', { text: '当前来源' }),
        el('dd', { text: S.state?.adapters?.source || 'bundled' }),
      ]),
    ]),
    card('网络', '公司网络或代理环境下可以填写代理。', [
      row('代理', textControl(cloud.proxy, (v) => savePrefs({ cloud: { proxy: v } }), { placeholder: 'http://127.0.0.1:7890（可选）' })),
      row('GitHub Token', textControl(cloud.token, (v) => savePrefs({ cloud: { token: v } }), { placeholder: '可选，用于提高 API 速率限制' })),
    ]),
    autoAdaptCard(),
  ]);
}

/**
 * Automatic adaptation: what the launcher worked out about each deployed port
 * on its own (entry point, argv shape, cache variable, preload command) instead
 * of needing a hand-written manifest entry per repository.
 */
/**
 * Readable form of an argv template: plain strings stay as they are, and a
 * `{when, args}` block becomes `[seriesS] --console series-s` so the panel
 * never prints "[object Object]".
 */
function fmtArgsTemplate(template) {
  return (template || [])
    .map((item) => {
      if (typeof item === 'string') return item;
      if (item && Array.isArray(item.args)) return `[${item.when || 'if'}] ${item.args.join(' ')}`;
      if (item && typeof item === 'object') return `[${item.when || 'if'}]`;
      return String(item);
    })
    .join(' ');
}

/**
 * Defensive accessors for the two things the adapt row prints about a port.
 * `profile` is null for ports that have no probe result yet (every verified
 * contract port, for instance), so nothing here may assume it exists.
 */
function cacheKeysOf(effective, profile) {
  const a = effective?.cacheEnvKeys || [];
  if (a.length) return a;
  const b = profile?.launch?.cacheEnvKeys || [];
  if (b.length) return b;
  return profile?.launch?.preload?.cacheEnvKeys || [];
}

function preloadOf(effective, profile) {
  return effective?.preload || profile?.preload || profile?.launch?.preload || null;
}

function autoAdaptCard() {
  const list = S.profiles || [];
  const body = [];
  body.push(el('p', {
    class: 'panel-note',
    text: '每个端口该跑哪个程序、带什么参数，随包清单里已经写好了真机验证过的启动契约；这里显示的是在本机重新探测的结果，只在契约缺失或你想覆盖时才起作用。',
  }));

  if (!list.length) {
    body.push(el('div', { class: 'hint-box', text: '还没有探测结果。部署一个端口后会自动探测，也可以点下面的按钮立即探测全部。' }));
  } else {
    list.forEach((item) => {
      const p = item.profile;
      const conf = p ? Math.round(p.confidence * 100) : 0;
      const tone = conf >= 60 ? 'ok' : conf >= 35 ? 'warn' : 'err';
      // What actually runs: the shipped contract when there is one, otherwise
      // whatever the probe worked out on this machine.
      const effective = item.adapter;
      const used = effective?.detected?.used || '';
      const verified = used === 'verified' || Boolean(effective?.verified);
      const effectiveArgs = fmtArgsTemplate(effective?.argsTemplate);
      body.push(el('div', { class: 'adapt-row' }, [
        el('div', { class: 'adapt-main' }, [
          el('div', { class: 'adapt-name' }, [
            el('span', { text: item.repo }),
            verified
              ? el('span', { class: 'adapt-badge ok', text: '随包契约' })
              : el('span', { class: `adapt-badge ${tone}`, text: p ? `${conf}%` : '未探测' }),
            item.stale && !verified ? el('span', { class: 'adapt-badge warn', text: '需重探' }) : null,
          ].filter(Boolean)),
          el('div', { class: 'adapt-meta', text: effective ? `${effective.exe}${effectiveArgs ? `　·　${effectiveArgs}` : '　·　仅环境变量'}` : '未知入口' }),
          cacheKeysOf(effective, p).length
            ? el('div', {
                class: 'adapt-meta dim',
                text: `缓存 ${cacheKeysOf(effective, p).join(' / ')}${preloadOf(effective, p) ? `　·　预编译 ${fmtArgsTemplate(preloadOf(effective, p).argsTemplate).split(' ').slice(0, 4).join(' ')}…` : ''}`,
              })
            : null,
        ].filter(Boolean)),
        el('button', {
          class: 'ghost-btn btn-sm',
          text: p ? '重新探测' : '探测',
          onclick: async (ev) => {
            const btn = ev.currentTarget;
            btn.disabled = true;
            btn.textContent = '探测中…';
            const res = await api.profile.detect({ repo: item.repo, force: true });
            btn.disabled = false;
            btn.textContent = p ? '重新探测' : '探测';
            if (!res?.ok) return toast(res?.error || '探测失败', 'err');
            toast(`${item.repo}：置信度 ${Math.round((res.profile?.confidence || 0) * 100)}%`, 'ok');
            await refreshProfiles();
            renderSettings();
          },
        }),
      ]));
    });
  }

  body.push(row('操作', [
    el('button', {
      class: 'btn-primary',
      text: '探测全部端口',
      onclick: async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true;
        btn.textContent = '探测中…';
        const res = await api.profile.detectAll({ force: true });
        btn.disabled = false;
        btn.textContent = '探测全部端口';
        if (!res?.ok) return toast(res?.error || '探测失败', 'err');
        toast(`已探测 ${res.detected}/${res.total} 个端口`, 'ok');
        await refreshProfiles();
        renderSettings();
      },
    }),
    el('button', {
      class: 'ghost-btn',
      text: S.selectedRepo ? `清除 ${S.selectedRepo} 的探测结果` : '清除探测结果',
      onclick: async () => {
        if (!S.selectedRepo) return toast('先在左侧选择一个仓库', 'warn');
        const res = await api.profile.clear({ repo: S.selectedRepo });
        if (!res?.ok) return toast(res?.error || '清除失败', 'err');
        toast(`${S.selectedRepo} 已回退到清单配置`, 'ok');
        await refreshProfiles();
        renderSettings();
      },
    }),
  ]));

  return card('自动适配（推荐）', '每个仓库的启动方式都不一样，这里由启动器自己识别，不需要逐个手写。', body);
}

async function refreshProfiles() {
  const res = await api.profile.list();
  if (res?.ok) S.profiles = res.profiles || [];
}

/**
 * Wallpaper Engine library block.
 * Reads the local Steam workshop library (app 431960) through the main process,
 * renders preview thumbnails and applies a wallpaper with one click. Video
 * wallpapers play as a muted loop behind the UI; scene wallpapers use their
 * preview frame and can be opened in Wallpaper Engine itself.
 */
function wallpaperEngineBlock(s) {
  const wrap = el('div', { class: 'weblock' });
  const status = el('div', { class: 'we-status', text: '正在读取 Wallpaper Engine 壁纸库…' });
  const grid = el('div', { class: 'wegrid' });
  const actions = el('div', { class: 'wp-actions' });
  let currentId = S.state?.wallpaper?.id || s.wallpaper?.weId || '';

  const paint = (payload) => {
    grid.innerHTML = '';
    actions.innerHTML = '';
    if (!payload || !payload.installed) {
      status.textContent = '没有检测到 Wallpaper Engine。';
      grid.appendChild(el('div', {
        class: 'we-empty',
        text: '安装并运行过 Wallpaper Engine 后，这里会列出你订阅的创意工坊壁纸。',
      }));
      actions.appendChild(el('button', {
        class: 'ghost-btn',
        text: '打开 Steam 商店页',
        onclick: () => api.shell.openExternal({ url: 'https://store.steampowered.com/app/431960/Wallpaper_Engine/' }),
      }));
      return;
    }
    const items = payload.items || [];
    if (!items.length) {
      status.textContent = '壁纸库里还没有项目。';
      grid.appendChild(el('div', {
        class: 'we-empty',
        text: '在 Wallpaper Engine 里订阅几张创意工坊壁纸后，回到这里点「刷新」。',
      }));
    } else {
      const scenes = items.filter((i) => i.type === 'scene' || i.type === 'web').length;
      const videos = items.filter((i) => i.type === 'video').length;
      status.textContent = `已找到 ${items.length} 张壁纸（场景 ${scenes} 张 · 视频 ${videos} 张），点击缩略图即可设为启动器背景。场景壁纸由内置引擎实时渲染，不需要 Wallpaper Engine 在后台运行。`;
    }
    for (const item of items) {
      const isScene = item.type === 'scene' || item.type === 'web';
      const tile = el('button', {
        class: 'we-tile',
        title: `${item.title}${isScene ? ' · 场景壁纸（实时渲染）' : item.dynamic ? ' · 视频壁纸' : ' · 静态壁纸'}`,
        onclick: () => applyWe(item),
      });
      // The thumbnail has to be a real <img>, not a CSS background: Chromium
      // refuses to paint custom-scheme (we-media://) images used as
      // background-image when an ancestor has a backdrop-filter, which is
      // exactly the case inside these glass cards. An <img> element loads the
      // same URL fine, so use one and let object-fit do the cropping.
      if (item.thumbUrl) {
        tile.appendChild(el('img', {
          class: 'we-tile-img',
          src: item.thumbUrl,
          alt: '',
          loading: 'lazy',
          decoding: 'async',
          draggable: 'false',
        }));
      }
      if (item.id === currentId) tile.classList.add('current');
      if (isScene) tile.appendChild(el('span', { class: 'we-badge dyn', text: '场景' }));
      else if (item.dynamic) tile.appendChild(el('span', { class: 'we-badge dyn', text: '视频' }));
      if (item.id === currentId) tile.appendChild(el('span', { class: 'we-badge', text: '当前' }));
      tile.appendChild(el('span', { class: 'we-badge play', text: 'WE 中播放' }));
      tile.addEventListener('click', (e) => {
        if (!e.altKey) return;
        e.preventDefault();
        e.stopPropagation();
        api.we.openInEngine({ id: item.id });
      });
      tile.appendChild(el('span', { class: 'we-tile-title', text: item.title || item.id }));
      grid.appendChild(tile);
    }
    actions.appendChild(el('button', { class: 'ghost-btn', text: '刷新壁纸库', onclick: () => load({ refresh: true }) }));
    if (payload.exe) {
      actions.appendChild(el('button', {
        class: 'ghost-btn',
        text: '打开 Wallpaper Engine',
        onclick: () => api.shell.showItem({ path: payload.exe }),
      }));
    }
  };

  const applyWe = async (item) => {
    const res = await api.we.apply({ id: item.id });
    if (!res?.ok) return toast(res?.error || '设置壁纸失败', 'err');
    S.settings = res.settings;
    S.state = res.state;
    currentId = item.id;
    applyAppearance();
    renderSettings();
    const isScene = item.type === 'scene' || item.type === 'web';
    const label = isScene ? '场景壁纸（实时渲染）' : item.dynamic ? '动态壁纸' : '背景';
    toast(`已设为${label}：${item.title}`, 'ok');
  };

  const load = async ({ refresh = false } = {}) => {
    status.textContent = '正在读取 Wallpaper Engine 壁纸库…';
    try {
      const res = await api.we.library({ limit: 48, refresh });
      if (!res?.ok) {
        status.textContent = res?.error || '读取壁纸库失败';
        return;
      }
      paint(res);
    } catch (err) {
      status.textContent = `读取壁纸库失败：${err.message}`;
    }
  };

  wrap.appendChild(grid);
  wrap.appendChild(status);
  wrap.appendChild(actions);
  load();
  return wrap;
}

function panelAppearance(s) {
  const wp = s.wallpaper || {};
  const ui = s.ui || {};
  const wpState = S.state?.wallpaper || {};
  // Only a still image can be previewed with CSS; video wallpapers need <video>.
  const current = wpState.enabled && wpState.source === 'file' ? wpState.url : '';
  const preview = el('div', {
    class: 'wp-preview',
    style: current ? `background-image:url("${current}")` : '',
  }, [current ? null : '未设置背景图']);
  return el('div', {}, [
    el('h3', { class: 'panel-title', text: '外观与背景' }),
    el('p', { class: 'panel-sub', text: '可以用 Wallpaper Engine 的创意工坊壁纸或自己的图片做启动器背景；动态壁纸会静音循环播放。启用后会切换成半透明的毛玻璃控件，保证按钮和文字依然清楚。' }),
    card('Wallpaper Engine 动态壁纸', '读取本机 Steam 创意工坊里的壁纸。视频壁纸循环播放；场景 / 网页壁纸由内置的 webwallgl 引擎实时渲染（不需要 Wallpaper Engine 在后台运行）。按住 Alt 点击缩略图可以让 Wallpaper Engine 直接播放它。', [
      wallpaperEngineBlock(s),
    ]),
    card('自定义背景', '支持 png / jpg / webp / gif / bmp，图片会复制到数据目录，原图移动或删除都不影响。', [
      preview,
      el('div', { class: 'wp-actions' }, [
        el('button', {
          class: 'btn-primary',
          text: wp.file ? '更换图片' : '选择图片',
          onclick: async () => {
            const res = await api.wallpaper.pick();
            if (res?.canceled) return;
            if (!res?.ok) return toast(res?.error || '设置背景失败', 'err');
            S.settings = res.settings;
            S.state = res.state;
            applyAppearance();
            toast('背景已更新', 'ok');
            renderSettings();
          },
        }),
        el('button', {
          class: 'ghost-btn',
          text: '移除背景',
          onclick: async () => {
            const res = await api.wallpaper.clear();
            if (res?.ok) {
              S.settings = res.settings;
              S.state = res.state;
              applyAppearance();
              renderSettings();
              toast('已移除背景', 'ok');
            }
          },
        }),
      ]),
    ]),
    card('显示效果', '', [
      row('启用背景', toggle(Boolean(wp.enabled), (v) => saveWallpaper({ enabled: v })), '关闭后回到默认的粉色界面。'),
      row('毛玻璃控件', toggle(wp.glass !== false, (v) => saveWallpaper({ glass: v })), '让按钮、弹层、卡片半透明并模糊背后的图片。'),
      row('压暗程度', rangeControl(Number(wp.dim ?? 38), 0, 90, (v) => previewWallpaper({ dim: v }), {
        format: (v) => `${Math.round(v)}%`,
        onCommit: (v) => saveWallpaper({ dim: v }),
      }), '背景越花，压暗多一点更好读。拖动时实时预览，松手后才保存。'),
      row('背景模糊', rangeControl(Number(wp.blur || 0), 0, 24, (v) => previewWallpaper({ blur: v }), {
        format: (v) => `${Math.round(v)}px`,
        onCommit: (v) => saveWallpaper({ blur: v }),
      }), '模糊背景图本身，让前景更突出。'),
    ]),
    card('界面缩放', '窗口偏大或偏小时可以整体缩放，和系统 DPI 缩放叠加生效。', [
      row('缩放比例', rangeControl(Number(ui.scale || 1), 0.8, 1.2, (v) => previewScale(v), {
        step: 0.05,
        format: (v) => `${Math.round(v * 100)}%`,
        onCommit: (v) => commitScale(v),
      }), '松手后生效并记住。'),
      row('重置缩放', [
        el('button', {
          class: 'ghost-btn',
          text: '100%',
          onclick: async () => {
            const res = await api.ui.setScale({ scale: 1 });
            if (res?.ok) {
              S.settings = res.settings;
              renderSettings();
            }
          },
        }),
      ]),
    ]),
  ]);
}

/** Repaint the wallpaper layers from a local settings patch (no IPC). */
function previewWallpaper(patch) {
  S.settings = { ...(S.settings || {}), wallpaper: { ...(S.settings?.wallpaper || {}), ...patch } };
  applyAppearance();
}

/** Local-only zoom preview while the slider is being dragged. */
function previewScale(value) {
  const clamped = Math.min(1.25, Math.max(0.7, Number(value) || 1));
  S.pendingScale = clamped;
  // Every zoom change makes Chromium re-lay-out the page and re-evaluate the
  // backdrop filters, so firing it on each pointer move is what made the
  // window feel like it was twitching. Two guards: at most one call per 60ms,
  // and while a drag is in flight the expensive blur layers are suspended via
  // `body.zooming` (see styles.css) and restored once the value settles.
  const shell = document.body;
  shell.classList.add('zooming');
  clearTimeout(previewScale.settle);
  previewScale.settle = setTimeout(() => shell.classList.remove('zooming'), 240);
  const now = performance.now();
  if (previewScale.last && now - previewScale.last < 60) {
    if (previewScale.frame) return;
    previewScale.frame = setTimeout(() => {
      previewScale.frame = 0;
      if (S.pendingScale) api.ui.previewScale({ scale: S.pendingScale });
    }, 60 - (now - previewScale.last));
    return;
  }
  previewScale.last = now;
  if (previewScale.frame) return;
  previewScale.frame = requestAnimationFrame(() => {
    previewScale.frame = 0;
    if (!S.pendingScale) return;
    api.ui.previewScale({ scale: S.pendingScale });
  });
}

async function commitScale(value) {
  const res = await api.ui.setScale({ scale: value });
  document.body.classList.remove('zooming');
  if (!res?.ok) return toast(res?.error || '缩放失败', 'err');
  S.settings = res.settings;
  S.pendingScale = 0;
}

function saveWallpaper(patch, debounced = false) {
  // Optimistic local update: the sliders already repainted via previewWallpaper,
  // so this only needs to persist. Keeping one debounce instance (instead of
  // creating a new one per call, which made the debounce a no-op) means a fast
  // drag results in a single IPC round-trip.
  S.settings = { ...(S.settings || {}), wallpaper: { ...(S.settings?.wallpaper || {}), ...patch } };
  const run = async () => {
    const res = await api.wallpaper.set(patch);
    if (!res?.ok) return toast(res?.error || '保存失败', 'err');
    // The handler still returns the full settings/state; take them without
    // forcing a panel rebuild (that would yank the slider under the pointer).
    if (res.settings) S.settings = res.settings;
    if (res.state) S.state = res.state;
  };
  if (debounced) {
    saveWallpaper.timer = saveWallpaper.timer || debounce(run, 220);
    saveWallpaper.timer();
  } else {
    run();
  }
}

/** Inline brand icons for the developer card (Simple Icons, CC0 paths). */
const DEV_ICONS = {
  qq:
    'M21.395 15.035a40 40 0 0 0-.803-2.264l-1.079-2.695c.001-.032.014-.562.014-.836C19.526 4.632 17.351 0 12 0S4.474 4.632 4.474 9.241c0 .274.013.804.014.836l-1.08 2.695a39 39 0 0 0-.802 2.264c-1.021 3.283-.69 4.643-.438 4.673.54.065 2.103-2.472 2.103-2.472 0 1.469.756 3.387 2.394 4.771-.612.188-1.363.479-1.845.835-.434.32-.379.646-.301.778.343.578 5.883.369 7.482.189 1.6.18 7.14.389 7.483-.189.078-.132.132-.458-.301-.778-.483-.356-1.233-.646-1.846-.836 1.637-1.384 2.393-3.302 2.393-4.771 0 0 1.563 2.537 2.103 2.472.251-.03.581-1.39-.438-4.673',
  douyin:
    'M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z',
};

function devIcon(kind) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `dev-icon ${kind}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', DEV_ICONS[kind]);
  path.setAttribute('fill', 'currentColor');
  svg.appendChild(path);
  return svg;
}

function devLink(kind, label, url) {
  return el('a', {
    class: `dev-link ${kind}`,
    onclick: () => api.shell.openExternal({ url }),
    title: url,
  }, [devIcon(kind), el('span', { text: label })]);
}

function panelAbout(s) {
  return el('div', {}, [
    el('h3', { class: 'panel-title', text: '关于 VI All-in-one Launcher' }),
    el('p', { class: 'panel-sub', text: '云控多仓库的 GTA VI PC 部署与启动器。所有游戏文件都来自你自己的转储，本程序不提供、不分发任何游戏资源。' }),
    card('开发人员', '启动器本体、部署引擎与界面均由塔菲Taffy 设计与实现。', [
      el('div', { class: 'dev-card' }, [
        el('div', { class: 'dev-avatar', text: '塔' }),
        el('div', { class: 'dev-info' }, [
          el('div', { class: 'dev-name' }, [
            el('span', { text: '塔菲Taffy' }),
            el('span', { class: 'dev-role', text: 'Developer' }),
          ]),
          el('div', { class: 'dev-links' }, [
            devLink('qq', 'QQ', 'https://qm.qq.com/q/iyTrBzRoNq'),
            devLink('douyin', '抖音', 'https://v.douyin.com/VokA9ZnkyVk/'),
          ]),
        ]),
      ]),
    ]),
    card('运行环境', '', [
      el('div', { class: 'kv' }, [
        el('dt', { text: '版本' }),
        el('dd', { text: `v${S.state?.version || '1.0.1'}` }),
        el('dt', { text: '系统' }),
        el('dd', { text: `${S.state?.platform} ${S.state?.arch} · ${S.state?.os?.release || ''} · ${S.state?.os?.cpus || '?'} 线程` }),
        el('dt', { text: '数据目录' }),
        el('dd', { text: S.state?.dataDir || '' }),
        el('dt', { text: '累计启动' }),
        el('dd', { text: `${s.stats?.launches || 0} 次${s.stats?.lastLaunchAt ? ` · 最近 ${fmtTime(s.stats.lastLaunchAt)}` : ''}` }),
      ]),
    ]),
    card('工程档案来源', '', [
      el('div', { class: 'about-links' }, [
        el('a', { text: 'vi.ramirinko.top 工程档案', onclick: () => api.shell.openExternal({ url: 'https://vi.ramirinko.top/' }) }),
      ]),
      el('div', { class: 'hint-box', html: '仓库是否有可部署产物，以发布页为准；没有发布产物的仓库会被标记为「跳过」，不会尝试下载源码编译。' }),
    ]),
    card('重置', '清空所有设置（不会删除已部署的目录和游戏文件）。', [
      el('button', {
        class: 'ghost-btn danger',
        text: '恢复默认设置',
        onclick: async () => {
          const res = await api.settings.reset();
          if (res?.ok) {
            S.settings = res.settings;
            S.state = res.state;
            toast('已恢复默认设置', 'ok');
            refreshState();
            renderSettings();
          }
        },
      }),
    ]),
  ]);
}

// ────────────────────────────────────────────────────────────── operations ──
function bindJob(job) {
  if (!job?.id) return;
  S.jobs.set(job.id, job);
  if (job.state === 'running') S.activeJobId = job.id;
  renderTaskStrip();
  renderHome();
}

async function startDeploy(repo) {
  const project = S.projects.find((p) => p.repo === repo);
  if (project && !project.deployable) {
    toast(project.skipReason || '该仓库没有可部署的构建产物，已跳过', 'err');
    return;
  }
  openConsole();
  await runDeploy(repo);
}

/**
 * Run a deployment and resolve when it ends: the installed entry on success,
 * null on failure. Used by both the 一键部署 button and the deploy-then-launch
 * flow on the home screen.
 */
function runDeploy(repo) {
  return new Promise(async (resolve) => {
    const res = await api.deploy.start({ repo });
    if (!res?.ok) {
      toast(res?.error || '部署失败', 'err');
      resolve(null);
      return;
    }
    bindJob(res.job);
    toast(`开始部署 ${repo}`, 'ok');
    const jobId = res.job?.id;
    let done = false;
    const finish = (payload) => {
      if (done) return;
      done = true;
      clearInterval(poll);
      unbind();
      resolve(payload || null);
    };
    // Safety net: if the job finished before the listener attached, poll once.
    const poll = setInterval(async () => {
      const list = await api.jobs.list();
      const snap = (list?.jobs || []).find((j) => j.id === jobId);
      if (snap && snap.state !== 'running') {
        finish(snap.state === 'done' ? snap.result : null);
      }
    }, 1000);
    const unbind = () => {
      offs.forEach((off) => {
        try {
          off();
        } catch {
          /* ignore */
        }
      });
    };
    const offs = [];
    offs.push(
      api.jobs.onEnd((snapshot) => {
        if (snapshot?.id !== jobId) return;
        if (snapshot.state === 'done') {
          toast(`${repo} 部署完成`, 'ok');
          finish(snapshot.result || null);
        } else {
          toast(snapshot.error || '部署失败', 'err');
          finish(null);
        }
      })
    );
  });
}

async function startPrecompile(repo) {
  const target = repo || S.selectedRepo;
  if (!target) return toast('请先选择仓库', 'err');
  const res = await api.precompile.start({ repo: target });
  if (!res?.ok) {
    toast(res?.error || '预编译失败', 'err');
    return;
  }
  bindJob(res.job);
  toast(`开始预编译 ${target}`, 'ok');
  openConsole();
}

async function clearCache() {
  const res = await api.precompile.clear({ repo: S.selectedRepo });
  if (!res?.ok) return toast(res?.error || '清理失败', 'err');
  toast('缓存已清空', 'ok');
  refreshPrecompileInfo();
  if (S.view === 'settings') renderSettings();
}

async function startLaunch() {
  const project = selectedProject();
  if (!project) return toast('请先选择仓库', 'err');
  if (!project.deployable) return toast(project.skipReason || '该仓库不可部署，已跳过', 'err');

  const avail = launchAvailability();
  if (avail === 'noGame') {
    settingsPanel = 'game';
    setView('settings');
    return toast('请先在设置里选择游戏目录', 'err');
  }

  // One click from a cold start: deploy first, then launch straight away.
  if (avail === 'notDeployed') {
    const ok = await confirmModal({
      title: '还没有部署这个仓库',
      sub: `将下载 ${project.repo} 的发布产物并部署到本地，完成后自动启动游戏。`,
      okLabel: '部署并启动',
    });
    if (!ok) return;
    const deployed = await runDeploy(project.repo);
    if (!deployed) return;
  }

  const res = await api.launch.start({ repo: project.repo });
  if (!res?.ok) {
    // A shell-only port (AnyXboxX) cannot start without its checkout; send the
    // user straight to the row that fixes it instead of showing a raw error.
    if (res?.needsClone) {
      settingsPanel = 'params';
      setView('settings');
      return toast(res.error || '该仓库需要 clone 目录', 'err', 9000);
    }
    if (res?.needsCloneBuild) {
      settingsPanel = 'params';
      setView('settings');
      return toast(res.error || 'clone 里还没有编译好的引擎', 'err', 12000);
    }
    return toast(res?.error || '启动失败', 'err');
  }
  bindJob(res.job);
  toast('正在启动游戏…', 'ok');
  openConsole();
}

/** Promise-based confirm dialog built on the same modal chrome. */
function confirmModal({ title, sub = '', okLabel = '确定', cancelLabel = '取消' }) {
  return new Promise((resolve) => {
    const close = (value) => {
      backdrop.remove();
      resolve(value);
    };
    const backdrop = el('div', { class: 'modal-backdrop', onclick: (e) => { if (e.target === backdrop) close(false); } }, [
      el('div', { class: 'modal' }, [
        el('div', { class: 'modal-title', text: title }),
        sub ? el('div', { class: 'modal-sub', text: sub }) : null,
        el('div', { class: 'modal-foot' }, [
          el('button', { class: 'ghost-btn', text: cancelLabel, onclick: () => close(false) }),
          el('button', { class: 'btn-primary', text: okLabel, onclick: () => close(true) }),
        ]),
      ]),
    ]);
    document.body.appendChild(backdrop);
  });
}

function openConsole() {
  setView('console');
  $('#console-title').textContent = '控制台';
}

function renderConsole() {
  const body = $('#console-body');
  body.innerHTML = '';
  for (const entry of S.consoleLog.slice(-2000)) {
    body.appendChild(el('div', { class: `l-${entry.level}`, text: entry.text }));
  }
  if (S.follow) body.scrollTop = body.scrollHeight;
}

function appendConsole(entry) {
  S.consoleLog.push(entry);
  if (S.consoleLog.length > 4000) S.consoleLog.splice(0, S.consoleLog.length - 4000);
  if (S.view === 'console') {
    const body = $('#console-body');
    body.appendChild(el('div', { class: `l-${entry.level}`, text: entry.text }));
    if (S.follow) body.scrollTop = body.scrollHeight;
  }
}

// ──────────────────────────────────────────────────────────────── refresh ──
async function refreshState() {
  const res = await api.state();
  if (!res?.ok) return;
  S.state = res.state;
  S.settings = res.state.settings;
  S.installed = res.state.installed || {};
  S.selectedRepo = res.state.settings?.ui?.selectedRepo || S.selectedRepo;
  if (res.state.news?.items) S.news = res.state.news.items;
  if (res.state.updates?.updates) S.updates = res.state.updates.updates;
  $('#version-pill').textContent = `v${res.state.version}`;
  applyTheme(res.state.theme);
  applyAppearance();
  renderUpdateChip();
  renderHome();
  if (S.view === 'settings') renderSettings();
  if (S.view === 'library') renderLibrary();
  refreshPrecompileInfo();
}

async function refreshPrecompileInfo() {
  const res = await api.precompile.info({ repo: S.selectedRepo });
  if (res?.ok) S.precompileInfo = res;
}

/**
 * Pull the news column again. The feed is derived from the dashboard, which the
 * main process loads in the background after the window is up — so a boot-time
 * refreshState() sees an empty timeline. Called once more when the catalogue
 * finishes loading.
 */
async function refreshNews() {
  const res = await api.news?.feed?.({ limit: 8, days: 14 });
  if (res?.items) {
    S.news = res.items;
    renderNews();
  }
}

async function loadCatalog({ refresh = false } = {}) {
  const res = await api.catalog.list({ refresh });
  if (!res?.ok && !(res?.projects || []).length) {
    // fall back to whatever the main process can still show
    S.projects = res?.projects || [];
    toast(res?.error ? `档案加载失败：${res.error}` : '档案为空', 'err');
    return;
  }
  S.projects = res.projects || [];
  S.state = { ...(S.state || {}), adapters: res.adapters, dashboard: { generatedAt: res.generatedAt, stats: res.stats } };
  // First run stays unselected — the home screen then reads "选择游戏仓库" /
  // "选择仓库后继续", exactly like the reference layout. A saved pick wins.
  renderHome();
  renderRepoList();
  renderQuickParams();
  if (S.view === 'library') renderLibrary();
}

// ─────────────────────────────────────────────────────────────────── wiring ──
function wireTitlebar() {
  $('#btn-min').addEventListener('click', () => api.window.minimize());
  $('#btn-max').addEventListener('click', () => api.window.toggleMaximize());
  $('#btn-close').addEventListener('click', () => api.window.close());
  $('#btn-back').addEventListener('click', () => setView('home'));
  api.window.onState((state) => {
    $('#btn-max').title = state.maximized ? '还原' : '最大化';
  });
}

function wireHome() {
  $('#repo-select').addEventListener('click', (event) => {
    event.stopPropagation();
    toggleRepoPopover();
  });
  $('#repo-search').addEventListener('input', (event) => {
    S.repoSearch = event.target.value;
    renderRepoList();
  });
  $('#btn-open-library').addEventListener('click', () => {
    closePopovers();
    setView('library');
  });
  $('#btn-settings').addEventListener('click', () => {
    settingsPanel = 'game';
    setView('settings');
  });
  $('#btn-launch').addEventListener('click', () => startLaunch());
  $('#btn-expand').addEventListener('click', (event) => {
    event.stopPropagation();
    const pop = $('#quick-popover');
    const willOpen = pop.hidden;
    closePopovers({ immediate: true });
    if (!willOpen) return;
    pop.hidden = false;
    $('#btn-expand').classList.add('open');
    $('#btn-expand').setAttribute('aria-expanded', 'true');
    renderQuickParams();
  });
  $('#btn-quick-more').addEventListener('click', () => {
    closePopovers();
    settingsPanel = 'params';
    setView('settings');
  });
  $('#btn-news-more').addEventListener('click', (event) => {
    event.stopPropagation();
    api.shell.openExternal({ url: 'https://vi.ramirinko.top/' });
  });
  $('#btn-task-console').addEventListener('click', () => openConsole());
  $('#btn-task-cancel').addEventListener('click', async () => {
    const job = currentJob();
    if (job) {
      await api.jobs.cancel({ jobId: job.id });
      toast('已请求取消');
    }
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.popover') && !event.target.closest('#repo-select') && !event.target.closest('#btn-expand')) {
      closePopovers();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (!$('#repo-popover').hidden || !$('#quick-popover').hidden) closePopovers();
      else if (S.view !== 'home') setView('home');
    }
    if (event.key === 'Enter' && S.view === 'home' && !$('#repo-popover').hidden) {
      const first = $('.repo-item:not(.disabled)', $('#repo-list'));
      if (first) first.click();
    }
  });
}

function wireLibrary() {
  $('#library-search').addEventListener('input', debounce((event) => {
    S.search = event.target.value;
    renderLibrary();
  }, 120));
  $('#library-filter').addEventListener('click', (event) => {
    const btn = event.target.closest('button');
    if (!btn) return;
    S.filter = btn.dataset.filter;
    $$('#library-filter button').forEach((b) => b.classList.toggle('active', b === btn));
    renderLibrary();
  });
  $('#btn-library-refresh').addEventListener('click', async () => {
    const res = await api.cloud.refresh({ force: true });
    if (!res?.ok) return toast(res?.error || '刷新失败', 'err');
    S.projects = res.projects || [];
    renderLibrary();
    toast(`档案已刷新：${S.projects.length} 个仓库`, 'ok');
  });
}

function wireSettings() {
  $('#settings-nav').addEventListener('click', (event) => {
    const btn = event.target.closest('button');
    if (!btn) return;
    settingsPanel = btn.dataset.panel;
    renderSettings();
  });
}

function wireConsole() {
  $('#btn-console-close').addEventListener('click', () => setView('home'));
  $('#btn-console-clear').addEventListener('click', () => {
    S.consoleLog = [];
    renderConsole();
  });
  $('#console-follow').addEventListener('change', (event) => {
    S.follow = event.target.checked;
  });
}

function wireJobs() {
  api.jobs.onStart((job) => bindJob(job));
  api.jobs.onProgress(({ id, progress }) => {
    const job = S.jobs.get(id);
    if (job) {
      job.progress = progress;
      renderTaskStrip();
    }
  });
  api.jobs.onLog(({ id, entry }) => {
    appendConsole(entry);
  });
  api.jobs.onEnd(async (snapshot) => {
    S.jobs.set(snapshot.id, snapshot);
    // Hide the strip before any await: the refresh below can hit the network and
    // would otherwise leave a finished job on screen for seconds.
    renderTaskStrip();
    renderHome();
    if (snapshot.state === 'done' && snapshot.kind === 'deploy') {
      toast(`部署完成：${snapshot.meta?.repo || ''}`, 'ok');
      await refreshState();
      await loadCatalog();
    } else if (snapshot.state === 'done' && snapshot.kind === 'precompile') {
      toast('预编译完成，缓存已就绪', 'ok');
      await refreshState();
    } else if (snapshot.state === 'done' && snapshot.kind === 'launch' && snapshot.result?.selfTest) {
      // The port verified the toolchain and exited by design. Say that, so the
      // user does not read the exit as "the game crashed on me again".
      toast('自检完成：该端口验证了 Xbox 桥接与着色器转译，但上游还不支持启动 GTA VI', 'ok', 9000);
    } else if (snapshot.state === 'failed') {
      // A launch failure carries the decoded Windows exception code; showing
      // "代码 2147483651" alone tells the user nothing actionable.
      const r = snapshot.result || {};
      if (snapshot.kind === 'launch' && r.title) {
        const tail = r.seriesSRetry ? '已自动改用 Series S 重试，仍然失败。' : r.hint || '';
        toast(`${snapshot.label} 失败：${r.title}${tail ? ` — ${tail}` : ''}`, 'err', 9000);
      } else {
        toast(`${snapshot.label} 失败：${snapshot.error || '未知错误'}`, 'err');
      }
    }
  });
  api.deploy.onPortsChanged(async () => {
    await refreshState();
  });
  api.catalog.onUpdated(async () => {
    if (!S.ready) return;
    await loadCatalog();
    await loadCachedIcons();
    // The news column is built from the dashboard the main process just loaded;
    // the boot-time refreshState() ran before that, so pull it again here.
    await refreshNews();
  });
  api.icons.onChange(({ icons }) => mergeIcons(icons));
  api.theme.onChange(({ theme }) => applyTheme(theme));
  api.updates.onChange((result) => applyUpdateResult(result));
  // Only repaint the background layer here: a full refreshState() would rebuild
  // the settings panel and yank the slider the user is still dragging.
  api.wallpaper.onChange(async () => {
    const res = await api.state();
    if (!res?.ok) return;
    S.state = res.state;
    S.settings = res.state?.settings || S.settings;
    applyAppearance();
  });
}

// ────────────────────────────────────────────────────────────────────── boot ──
async function boot() {
  wireTitlebar();
  wireHome();
  wireLibrary();
  wireSettings();
  wireConsole();
  wireJobs();

  await refreshState();
  // Render the reference-accurate home screen immediately, then fill data in.
  renderHome();
  await loadCachedIcons();
  await loadCatalog({ refresh: false });
  await loadCachedIcons();
  renderQuickParams();
  S.ready = true;
  // The dashboard may have finished loading in the main process before the
  // renderer was ready, in which case the catalog:updated event was dropped
  // (the handler bails while !S.ready). Pull the news column once here.
  await refreshNews();
  // Release tracking runs in the main process a few seconds after start-up and
  // reports back through updates:onChange, so the chip appears on its own.
  const lastView = S.settings?.ui?.lastView;
  setView(lastView === 'library' || lastView === 'settings' ? 'home' : 'home');
}

boot().catch((err) => {
  console.error(err);
  toast(`启动失败：${err.message}`, 'err');
});

// Hook used by the screenshot harness (LAUNCHER_VI_VIEW / LAUNCHER_VI_PANEL).
window.__launcherTest = (view, panel) => {
  if (panel) settingsPanel = panel;
  if (view) setView(view);
  else if (panel) setView('settings');
  return { view: S.view, panel: settingsPanel };
};

// Exposed so the screenshot harness can switch the selected port and read the
// resolved precompile payload without depending on list-item markup.
window.__launcherSelect = async (repo) => {
  selectRepo(repo);
  await refreshPrecompileInfo();
  if (S.view === 'settings') renderSettings();
  return { repo: S.selectedRepo, info: S.precompileInfo };
};

// Hook used by the screenshot harness to exercise the top-left notification.
window.__testToast = (message, kind) => toastTopLeft(message, kind);

// Hook used by the screenshot harness to fill the console with a realistic
// transcript so promo stills do not show an empty log pane.
window.__testConsole = (entries) => {
  S.consoleLog = (entries || []).map((e) => ({ level: e.level || 'info', text: e.text }));
  if (S.view === 'console') renderConsole();
  return S.consoleLog.length;
};

// Hook used by the screenshot harness to refresh the detected launch profiles
// and repaint the settings panel without a full reload.
window.__launcherReloadProfiles = async () => {
  await refreshProfiles();
  if (S.view === 'settings') renderSettings();
  return S.profiles.length;
};
