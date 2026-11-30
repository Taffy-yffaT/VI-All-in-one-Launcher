'use strict';
/**
 * VI All-in-one Launcher — main process.
 *
 * Wires the windows, the store, the cloud catalogue, the adapter registry and
 * the three engines (deploy / precompile / launch) behind a small IPC surface.
 */
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, Tray, nativeImage, protocol } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

const { Store } = require('./store');
const { JobManager } = require('./lib/job');
const { defaultDataDir, ensureDir, repoSegment, slugify } = require('./lib/paths');
const { DashboardCache, getJson } = require('./lib/net');
const { seedCache } = require('./lib/seed');

/**
 * The proxy the user typed in settings, or undefined to let lib/net.js pick a
 * route (direct first, then the Windows system proxy). Passing a concrete
 * value pins it; passing undefined keeps both routes available.
 */
function explicitProxy(configured) {
  const value = String(configured || '').trim();
  return value || undefined;
}
const { AdapterRegistry } = require('./adapters');
const { Catalog } = require('./catalog');
const { deployPort, pickAsset, pickRelease } = require('./deploy');
const { runPrecompile, buildPrecompileArgs, resolveCacheDir, portCacheDir, precompileSupport } = require('./engine/precompile');
const { startPort, findGameExe, buildLaunch, resolvePortExe } = require('./engine/launch');
const { detectSilentPlan, formatPlan } = require('./engine/headless');
const { detectProfile, effectiveAdapter, ProfileStore } = require('./engine/profile');
const {
  cloneEnv,
  cloneEngine,
  cloneStatus,
  findClone,
  rememberClone,
  extractClone,
  cloneRequirement,
} = require('./engine/clones');
const { dirSize, rmrf } = require('./lib/fsx');
const { findGameDirs, readVictoryToml } = require('./lib/scan');
const { IconStore } = require('./icons');
const { WallpaperStore } = require('./wallpaper');
const { ThemeStore, DEFAULT_THEME, DEFAULT_PRIMARY, buildTheme, hexToRgb } = require('./theme');
const { WallpaperEngine } = require('./wallpaper-engine');
const { MediaStore, registerPrivileges, SCHEME } = require('./media');
const { SceneStore, registerScenePrivileges, SCENE_SCHEME } = require('./scene-store');
const { buildFeed } = require('./news');
const { diffRelease, planUpdates, shouldCheck, formatUpdateSummary, compareVersions } = require('./engine/updates');

const IS_DEV = process.argv.includes('--dev') || process.env.LAUNCHER_VI_DEV === '1';
const DATA_DIR = ensureDir(defaultDataDir());
const LOG_DIR = ensureDir(path.join(DATA_DIR, 'logs'));

// A fresh machine has no cache/ yet. Ship a snapshot of the site archive and the
// project icons inside the app so the first window is populated even offline.
const SEED_DIR = path.join(__dirname, '..', '..', 'resources', 'seed');
const SEED = seedCache({
  seedDir: SEED_DIR,
  cacheDir: path.join(DATA_DIR, 'cache'),
  log: (m) => {
    try {
      fs.appendFileSync(path.join(LOG_DIR, 'launcher.log'), `${new Date().toISOString()} [seed] ${m}\n`);
    } catch {
      /* logging must never break startup */
    }
  },
});

let mainWindow = null;
let tray = null;
let quitting = false;

const store = new Store(DATA_DIR);
store.save({ dataDir: DATA_DIR });

const jobs = new JobManager();
const dashboardCache = new DashboardCache(DATA_DIR);

const wallpaper = new WallpaperStore({ dataDir: DATA_DIR, log: (m) => writeLog('wallpaper', m) });
const themes = new ThemeStore({ dataDir: DATA_DIR, log: (m) => writeLog('theme', m) });
const media = new MediaStore({ log: (m) => writeLog('media', m) });
const wallpaperEngine = new WallpaperEngine({ log: (m) => writeLog('we', m), media });
// Scene / web wallpapers are rendered by the vendored webwallgl engine inside a
// `we-scene://` page; that scheme serves the workshop project and WE's own
// assets, so the engine's fetch()-based httpSource() works without any change.
const sceneStore = new SceneStore({
  log: (m) => writeLog('scene', m),
  staticRoot: path.join(__dirname, '..', '..', 'resources', 'wallpaper-scene'),
  assetsDir: '',
});
// The renderer streams Wallpaper Engine videos through we-media://, which has
// to be declared privileged before the app becomes ready.
registerPrivileges(protocol);
registerScenePrivileges(protocol);
const icons = new IconStore({
  dataDir: DATA_DIR,
  log: (m) => writeLog('icon', m),
  proxy: explicitProxy(store.get().cloud?.proxy),
  dashboardUrl: store.get().cloud?.dashboardUrl || '',
});

const registry = new AdapterRegistry({
  bundledFile: path.join(__dirname, '..', '..', 'resources', 'adapters.json'),
  dataDir: DATA_DIR,
  log: (m) => writeLog('adapter', m),
});

const catalog = new Catalog({ registry, dataDir: DATA_DIR, log: (m) => writeLog('catalog', m), icons });
catalog.setCloud({ token: store.get().cloud?.token || '', proxy: explicitProxy(store.get().cloud?.proxy) });

// ----------------------------------------------------------------- profiles ---
// Ports are packaged too differently for a hand-written adapter each. A profile
// is what the launcher learns about a deployed port by itself: its entry point,
// its argv shape from `--help`, and the environment names baked into its image.
const profiles = new ProfileStore(path.join(DATA_DIR, 'cache', 'profiles.json'));

/**
 * The adapter to actually run for `repo`: the manifest entry with any detected
 * gaps filled in. A curated adapter always wins, so detection can never make a
 * known-good port worse.
 */
function adapterFor(repo) {
  const base = registry.get(repo);
  if (!base) return null;
  const entry = store.get().installed?.[repo];
  if (!entry?.portDir) return base;
  const profile = profiles.get(repo);
  if (!profile || !profiles.isFresh(repo, entry.portDir)) return base;
  return effectiveAdapter(base, profile);
}

/**
 * Detect (or re-detect) how to run a deployed port and remember the result.
 * Never throws: a failed probe leaves the manifest adapter in charge.
 */
async function detectPortProfile(repo, { deep = true, force = false } = {}) {
  const entry = store.get().installed?.[repo];
  if (!entry?.portDir || !fs.existsSync(entry.portDir)) {
    return { ok: false, error: '该仓库尚未部署' };
  }
  if (!force && profiles.isFresh(repo, entry.portDir)) {
    return { ok: true, profile: profiles.get(repo), cached: true };
  }
  const adapter = registry.get(repo);
  try {
    const profile = await detectProfile({ repo, portDir: entry.portDir, exe: entry.exe, adapter, deep });
    profiles.set(repo, profile);
    writeLog('profile', `${repo}: conf=${profile.confidence} entry=${profile.entry} args=${JSON.stringify(profile.launch?.argsTemplate || [])}`);
    return { ok: true, profile };
  } catch (err) {
    writeLog('profile', `${repo}: 探测失败 ${err.message}`);
    return { ok: false, error: err.message };
  }
}

/**
 * A compact, renderer-safe view of an adapter's launch contract.
 */
function summarizeAdapter(adapter) {
  if (!adapter) return null;
  const launch = adapter.launch || {};
  return {
    repo: adapter.repo,
    exe: launch.exe || '',
    argsTemplate: launch.argsTemplate || [],
    envKeys: Object.keys(launch.envParams || adapter.env || {}),
    cacheEnvKeys: launch.cacheEnvKeys || [],
    seriesArgs: launch.seriesArgs || [],
    guiOnly: Boolean(launch.guiOnly),
    verified: Boolean(launch.verified),
    notes: launch.notes || '',
    preload: adapter.preload ? { exe: adapter.preload.exe, argsTemplate: adapter.preload.argsTemplate || [] } : null,
    detected: launch.detected || null,
  };
}

/**
 * A port's checkout situation, in the shape the renderer can show. Ports that
 * ship only a shell (AnyXboxX) need their clone around them; everything else
 * reports `needed: false` and the UI stays quiet.
 */
function cloneView(repo) {
  const settings = store.get();
  const adapter = adapterFor(repo);
  const entry = settings.installed?.[repo];
  return cloneStatus({
    repo,
    adapter,
    portDir: entry?.portDir || '',
    settings: { ...settings, dataDir: DATA_DIR },
  });
}

/**
 * A prebuilt engine inside a port's checkout, when there is one. AnyXboxX's
 * shell only exists to build and start `third_party/victory`; when that build
 * is already there we can start it ourselves and never show the shell.
 */
function cloneEngineFor(repo) {
  const settings = store.get();
  const adapter = adapterFor(repo);
  const entry = settings.installed?.[repo];
  return cloneEngine({
    repo,
    adapter,
    portDir: entry?.portDir || '',
    settings: { ...settings, dataDir: DATA_DIR },
  });
}

/** Environment a port needs so it can find its checkout. */
function cloneEnvFor(repo) {
  const settings = store.get();
  const adapter = adapterFor(repo);
  const entry = settings.installed?.[repo];
  return cloneEnv({
    repo,
    adapter,
    portDir: entry?.portDir || '',
    settings: { ...settings, dataDir: DATA_DIR },
  });
}

/** Run detection for every installed port, one at a time. */
async function detectAllProfiles({ deep = true, force = false } = {}) {
  const installed = store.installedList();
  const out = [];
  for (const entry of installed) {
    const res = await detectPortProfile(entry.repo, { deep, force });
    out.push({ repo: entry.repo, ok: res.ok, error: res.error, profile: res.profile });
  }
  return out;
}

// ---------------------------------------------------------------- logging ---
function writeLog(scope, message) {
  const line = `[${new Date().toISOString()}] [${scope}] ${message}\n`;
  try {
    fs.appendFileSync(path.join(LOG_DIR, 'launcher.log'), line, 'utf8');
  } catch {
    /* ignore */
  }
  if (IS_DEV) process.stdout.write(line);
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

jobs.bus.on('job:start', (snap) => send('job:start', snap));
jobs.bus.on('job:log', (payload) => send('job:log', payload));
jobs.bus.on('job:progress', (payload) => send('job:progress', payload));
jobs.bus.on('job:end', (snap) => send('job:end', snap));

// ----------------------------------------------------------------- window ---
function iconPath() {
  const ico = path.join(__dirname, '..', '..', 'assets', 'icon.ico');
  const png = path.join(__dirname, '..', '..', 'assets', 'icon.png');
  if (fs.existsSync(ico)) return ico;
  if (fs.existsSync(png)) return png;
  return undefined;
}

/**
 * Screenshot hook for automated visual checks (no user interaction needed).
 *   LAUNCHER_VI_SHOT=<file.png>       capture, then quit
 *   LAUNCHER_VI_VIEW=home|library|settings|console
 *   LAUNCHER_VI_PANEL=game|params|precompile|cloud|about
 *   LAUNCHER_VI_DELAY=<ms>            settle time before the capture
 */
async function captureForTest() {
  const out = process.env.LAUNCHER_VI_SHOT;
  if (!out) return;
  const delay = Number(process.env.LAUNCHER_VI_DELAY || 1200);
  try {
    await new Promise((r) => setTimeout(r, delay));
    const view = process.env.LAUNCHER_VI_VIEW || '';
    const panel = process.env.LAUNCHER_VI_PANEL || '';
    if (view || panel) {
      const script = `window.__launcherTest && window.__launcherTest(${JSON.stringify(view)}, ${JSON.stringify(panel)})`;
      await mainWindow.webContents.executeJavaScript(script, true).catch(() => {});
      await new Promise((r) => setTimeout(r, 600));
    }
    if (process.env.LAUNCHER_VI_SCRIPT) {
      const file = path.resolve(process.env.LAUNCHER_VI_SCRIPT);
      const code = fs.readFileSync(file, 'utf8');
      await mainWindow.webContents.executeJavaScript(code, true);
      const result = await mainWindow.webContents.executeJavaScript('window.__TEST', true);
      fs.writeFileSync(path.resolve(process.env.LAUNCHER_VI_SHOT || 'test-result.json').replace(/\.png$/, '') + '.result.json', JSON.stringify(result, null, 2));
      // Let layout/scroll changes settle before the frame is captured.
      await new Promise((r) => setTimeout(r, 400));
    }
    const image = await mainWindow.webContents.capturePage();
    ensureDir(path.dirname(path.resolve(out)));
    fs.writeFileSync(path.resolve(out), image.toPNG());
    writeLog('app', `screenshot ${out}`);
  } catch (err) {
    writeLog('app', `screenshot failed: ${err.message}`);
  } finally {
    quitting = true;
    app.quit();
  }
}

function applyZoom() {
  // The promo harness can pin a zoom so screenshots come out at a known size.
  const forced = Number(process.env.LAUNCHER_VI_ZOOM || 0);
  const scale = forced > 0 ? forced : Number(store.get().ui?.scale || 1);
  const factor = Math.min(1.25, Math.max(0.7, Number.isFinite(scale) ? scale : 1));
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.setZoomFactor(factor);
  }
  return factor;
}

function createWindow() {
  const ui = store.get().ui || {};
  // The promo harness can open the window at an exact size (16:9 stills).
  const sizeMatch = /^(\d+)x(\d+)$/.exec(String(process.env.LAUNCHER_VI_SIZE || ''));
  const winW = sizeMatch ? Math.max(860, Number(sizeMatch[1])) : 1040;
  const winH = sizeMatch ? Math.max(520, Number(sizeMatch[2])) : 604;
  mainWindow = new BrowserWindow({
    width: winW,
    height: winH,
    minWidth: 860,
    minHeight: 520,
    frame: false,
    transparent: false,
    backgroundColor: '#FFF7FA',
    show: false,
    resizable: true,
    maximizable: true,
    fullscreenable: false,
    title: 'VI All-in-one Launcher',
    icon: iconPath(),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), {
    query: { dev: IS_DEV ? '1' : '0' },
  });

  mainWindow.once('ready-to-show', () => {
    applyZoom();
    mainWindow.show();
    if (IS_DEV) mainWindow.webContents.openDevTools({ mode: 'detach' });
    if (process.env.LAUNCHER_VI_SHOT) captureForTest();
  });

  mainWindow.on('close', (event) => {
    if (!quitting && store.get().ui?.closeToTray && tray) {
      event.preventDefault();
      mainWindow.hide();
      return;
    }
    if (!quitting) {
      // stop every child process before the window goes away
      jobs.cancelAll();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // external links open in the browser, never inside the app
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) {
      event.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });

  // Let the renderer know the real window state (frameless title bar buttons).
  const emitState = () => {
    if (!mainWindow) return;
    send('window:state', {
      maximized: mainWindow.isMaximized(),
      fullscreen: mainWindow.isFullScreen(),
      focused: mainWindow.isFocused(),
    });
  };
  for (const ev of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'focus', 'blur']) {
    mainWindow.on(ev, emitState);
  }
}

function createTray() {
  const image = nativeImage.createFromPath(iconPath() || '');
  if (image.isEmpty()) return;
  tray = new Tray(image);
  tray.setToolTip('VI All-in-one Launcher');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => mainWindow?.show() },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ])
  );
  tray.on('click', () => mainWindow?.show());
}

// -------------------------------------------------------------- app state ---
function snapshotState() {
  const settings = store.get();
  const installed = settings.installed || {};
  const gameExe = settings.gameExe || findGameExe(settings.gameDir);
  return {
    settings,
    dataDir: DATA_DIR,
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    os: { release: os.release(), totalMem: os.totalmem(), cpus: os.cpus().length },
    gameExe,
    installed,
    jobs: jobs.active(),
    adapters: registry.meta(),
    cacheDir: resolveCacheDir(settings),
    dashboard: catalog.dashboard
      ? { generatedAt: catalog.dashboard.generatedAt || '', stats: catalog.dashboard.stats || null }
      : null,
    wallpaper: wallpaperState(settings),
    theme: activeTheme(settings),
    news: buildFeed(catalog.dashboard, { limit: 8, days: 14 }),
    updates: settings.updates?.lastResult || null,
    paths: {
      dataDir: DATA_DIR,
      logDir: LOG_DIR,
      logFile: path.join(LOG_DIR, 'launcher.log'),
      downloads: path.join(DATA_DIR, 'downloads'),
      ports: settings.deployRoot || path.join(DATA_DIR, 'ports'),
      cache: resolveCacheDir(settings),
    },
    isDev: IS_DEV,
  };
}

/**
 * A port upgrade usually invalidates the warmed shader cache. When the setting
 * is on, drop that port's cache folder so the next launch re-warms cleanly.
 */
async function handleVersionChange(adapter, entry, job) {
  const settings = store.get();
  const repo = adapter.repo;
  const seen = (settings.seenVersions || {})[repo] || '';
  const now = String(entry.version || '');
  const changed = Boolean(seen) && seen !== now;
  store.save({ seenVersions: { [repo]: now } });
  if (!changed || !settings.precompile?.clearOnVersionChange) return;
  const dir = portCacheDir(settings, repo);
  job.log(`版本 ${seen} → ${now}，清理旧着色器缓存：${dir}`, 'warn');
  try {
    await rmrf(dir);
  } catch (err) {
    job.log(`清理缓存失败：${err.message}`, 'warn');
  }
}

async function loadDashboard({ force = false } = {}) {
  const cloud = store.get().cloud || {};
  try {
    const res = await dashboardCache.fetch(cloud.dashboardUrl, {
      force,
      ttlMinutes: cloud.manifestTtlMinutes || 360,
      proxy: explicitProxy(cloud.proxy),
    });
    catalog.setDashboard(res.payload);
    writeLog('dashboard', `loaded cached=${res.cached} stale=${res.stale} projects=${(res.payload.projects || []).length}`);
    // Warm project icons in the background: the UI shows initials until these land.
    const projects = catalog.projects();
    icons
      .bulk(projects, { concurrency: 6 })
      .then((map) => {
        writeLog('icon', `warmed ${Object.keys(map).length}/${projects.length}`);
        if (Object.keys(map).length) send('icons:changed', { icons: map });
      })
      .catch((err) => writeLog('icon', `warm failed: ${err.message}`));
    return { ok: true, cached: res.cached, stale: Boolean(res.stale), error: res.error || '', payload: res.payload };
  } catch (err) {
    writeLog('dashboard', `failed: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

function ensureGameDefaults() {
  const settings = store.get();
  const patch = {};
  if (!settings.gameExe) {
    const found = findGameExe(settings.gameDir);
    if (found) patch.gameExe = found;
  }
  if (!settings.precompile.cacheDir) {
    patch.precompile = { cacheDir: path.join(DATA_DIR, 'cache') };
  }
  if (!settings.deployRoot) patch.deployRoot = path.join(DATA_DIR, 'ports');
  if (Object.keys(patch).length) store.save(patch);
}

/**
 * Point the scene bridge at Wallpaper Engine's own `assets/` folder, which holds
 * the materials (`.tex`) and fonts scene wallpapers reference. Without it the
 * engine still renders, but particles and util textures fall back to procedural
 * approximations, so do it once at boot and after every detection.
 */
function syncSceneAssets() {
  try {
    const info = wallpaperEngine.detect();
    const dir = info.dir ? path.join(info.dir, 'assets') : '';
    const applied = sceneStore.setAssetsDir(dir);
    if (applied) writeLog('scene', `assets: ${applied}`);
  } catch (err) {
    writeLog('scene', `asset probe failed: ${err.message}`);
  }
}

/**
 * Which picture should the accent colour be sampled from? The Wallpaper Engine
 * preview is the best source (it is a plain JPEG even for scene projects); a
 * custom background falls back to the copied file itself.
 */
function themeSourceFile(settings) {
  const wp = settings.wallpaper || {};
  if (!wp.enabled) return '';
  if (wp.source === 'we') {
    if (wp.wePreview && fs.existsSync(wp.wePreview)) return wp.wePreview;
    if (wp.weFile && /\.(png|jpe?g|webp|gif|bmp)$/i.test(wp.weFile) && fs.existsSync(wp.weFile)) return wp.weFile;
    return '';
  }
  if (wp.file) {
    const full = wallpaper.resolve(wp.file);
    if (full && fs.existsSync(full)) return full;
  }
  return '';
}

let themeCacheKey = '';
let themeCacheValue = null;

/** Accent palette for the current wallpaper (cached by file identity). */
function activeTheme(settings = store.get()) {
  const custom = settings.ui?.themeMode === 'custom' ? String(settings.ui?.themeAccent || '') : '';
  if (custom) {
    return { ...buildTheme(hexToRgb(custom) || DEFAULT_PRIMARY), source: 'custom' };
  }
  const file = themeSourceFile(settings);
  if (!file) return { ...DEFAULT_THEME };
  const key = `${file}|${settings.wallpaper?.weId || ''}`;
  if (key === themeCacheKey && themeCacheValue) return themeCacheValue;
  let theme = null;
  try {
    theme = themes.get(file, { nativeImage });
  } catch (err) {
    writeLog('theme', `analyze failed: ${err.message}`);
  }
  const value = theme || { ...DEFAULT_THEME };
  themeCacheKey = key;
  themeCacheValue = value;
  return value;
}

function wallpaperState(settings) {
  const wp = (settings || store.get()).wallpaper || {};
  if (!wp.enabled) return { enabled: false, source: 'none' };
  if (wp.source === 'we' && wp.weFile) {
    const kind = wp.weKind || (/\.(mp4|webm|mov|m4v|mkv)$/i.test(wp.weFile) ? 'video' : 'image');
    if (kind === 'scene' || kind === 'web') {
      const sceneUrl = sceneStore.sceneUrl({
        dir: wp.weDir || path.dirname(wp.weFile),
        type: kind === 'web' ? 'web' : 'scene',
        fit: 'cover',
        fps: 30,
        dpr: 0,
        localAssets: '1',
      });
      if (sceneUrl) {
        return {
          enabled: true,
          source: 'we',
          kind,
          sceneUrl,
          previewUrl: wp.wePreview ? media.urlFor(wp.wePreview) : '',
          id: wp.weId || '',
          title: wp.weTitle || '',
        };
      }
    }
    const url = media.urlFor(wp.weFile);
    if (url) {
      return {
        enabled: true,
        source: 'we',
        kind,
        url,
        id: wp.weId || '',
        title: wp.weTitle || '',
      };
    }
  }
  const info = wallpaper.info(wp.file);
  if (!info) return { enabled: false, source: 'none' };
  return { enabled: true, source: 'file', kind: 'image', url: info.url, name: info.name };
}

// -------------------------------------------------------------------- IPC ---
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      writeLog('ipc', `${channel} failed: ${err.stack || err.message}`);
      return { ok: false, error: err.message || String(err) };
    }
  });
}

handle('app:state', () => ({ ok: true, state: snapshotState() }));

handle('app:paths', () => ({
  ok: true,
  paths: {
    dataDir: DATA_DIR,
    logDir: LOG_DIR,
    downloads: path.join(DATA_DIR, 'downloads'),
    ports: store.get().deployRoot || path.join(DATA_DIR, 'ports'),
    cache: resolveCacheDir(store.get()),
    settingsFile: path.join(DATA_DIR, 'settings.json'),
    logFile: path.join(LOG_DIR, 'launcher.log'),
  },
}));

// --- window controls (frameless) ---
ipcMain.on('window:minimize', () => mainWindow?.minimize());
ipcMain.on('window:toggle-maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});
ipcMain.on('window:close', () => mainWindow?.close());

// --- settings ---
handle('settings:get', () => ({ ok: true, settings: store.get(), state: snapshotState() }));

handle('settings:save', (patch) => {
  if (!patch || typeof patch !== 'object') return { ok: false, error: '无效的设置数据' };
  const before = JSON.stringify(store.get());
  const data = store.save(patch);
  if (JSON.stringify(data) !== before) writeLog('settings', 'saved');
  catalog.setCloud({ token: data.cloud?.token || '', proxy: explicitProxy(data.cloud?.proxy) });
  icons.setCloud({ proxy: explicitProxy(data.cloud?.proxy), dashboardUrl: data.cloud?.dashboardUrl || '' });
  if (patch.ui && Object.prototype.hasOwnProperty.call(patch.ui, 'scale')) applyZoom();
  if (patch.updates) scheduleUpdateTimer();
  return { ok: true, settings: data, state: snapshotState() };
});

handle('settings:reset', () => {
  store.reset();
  store.save({ dataDir: DATA_DIR });
  ensureGameDefaults();
  applyZoom();
  scheduleUpdateTimer();
  return { ok: true, settings: store.get(), state: snapshotState() };
});

// --- zoom / display scale ---
handle('ui:set-scale', ({ scale } = {}) => {
  const value = Math.min(1.25, Math.max(0.7, Number(scale) || 1));
  store.save({ ui: { scale: value } });
  const factor = applyZoom();
  writeLog('ui', `scale ${Math.round(factor * 100)}%`);
  return { ok: true, scale: factor, settings: store.get() };
});

/** Live zoom while the slider is being dragged: no disk write, no state echo. */
handle('ui:preview-scale', ({ scale } = {}) => {
  const value = Math.min(1.25, Math.max(0.7, Number(scale) || 1));
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.setZoomFactor(value);
  return { ok: true, scale: value };
});

// --- wallpaper ---
handle('wallpaper:pick', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择背景图片',
    defaultPath: store.get().wallpaper?.file ? undefined : undefined,
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] }],
    properties: ['openFile'],
  });
  if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
  const adopted = wallpaper.adopt(res.filePaths[0]);
  const settings = store.save({
    wallpaper: { enabled: true, source: 'file', file: adopted.file, weId: '', weFile: '', weTitle: '', weKind: '' },
  });
  writeLog('wallpaper', `set ${adopted.file}`);
  send('wallpaper:changed', snapshotState().wallpaper);
  refreshTheme('wallpaper picked');
  return {
    ok: true,
    wallpaper: adopted.info ? { enabled: true, url: adopted.info.url, name: adopted.info.name } : { enabled: false },
    settings,
    state: snapshotState(),
  };
});

handle('wallpaper:set', ({ enabled, dim, blur, glass } = {}) => {
  const patch = {};
  if (enabled !== undefined) patch.enabled = Boolean(enabled);
  if (dim !== undefined) patch.dim = Math.min(90, Math.max(0, Number(dim) || 0));
  if (blur !== undefined) patch.blur = Math.min(24, Math.max(0, Number(blur) || 0));
  if (glass !== undefined) patch.glass = Boolean(glass);
  const settings = store.save({ wallpaper: patch });
  // dim / blur / glass are pure renderer-side effects: the UI already painted
  // them optimistically, so broadcasting a full state snapshot here would only
  // cost a re-render per slider pixel. Only visibility changes matter to others.
  if (enabled !== undefined) {
    send('wallpaper:changed', wallpaperState(settings));
    refreshTheme('wallpaper toggled');
  }
  return { ok: true, settings };
});

handle('wallpaper:clear', () => {
  wallpaper.clearFiles();
  const settings = store.save({
    wallpaper: { enabled: false, source: 'none', file: '', weId: '', weFile: '', weTitle: '', weKind: '' },
  });
  writeLog('wallpaper', 'cleared');
  send('wallpaper:changed', snapshotState().wallpaper);
  refreshTheme('wallpaper cleared');
  return { ok: true, settings, state: snapshotState() };
});

// --- accent theme --------------------------------------------------------
handle('theme:get', () => {
  const settings = store.get();
  return {
    ok: true,
    theme: activeTheme(settings),
    mode: settings.ui?.themeMode === 'custom' ? 'custom' : 'auto',
    accent: settings.ui?.themeAccent || '',
  };
});

/**
 * Switch between "follow the wallpaper" and a hand-picked accent. The renderer
 * applies the palette locally, so this only persists the choice and broadcasts
 * the freshly computed palette.
 */
handle('theme:set', ({ mode, accent } = {}) => {
  const patch = {};
  if (mode === 'auto' || mode === 'custom') patch.themeMode = mode;
  if (accent !== undefined) patch.themeAccent = String(accent || '');
  store.save({ ui: patch });
  themeCacheKey = '';
  themeCacheValue = null;
  const theme = activeTheme(store.get());
  writeLog('theme', `mode=${patch.themeMode || 'auto'} accent=${theme.primary} (${theme.source})`);
  send('theme:changed', { theme, mode: store.get().ui?.themeMode === 'custom' ? 'custom' : 'auto' });
  return { ok: true, theme, mode: store.get().ui?.themeMode === 'custom' ? 'custom' : 'auto' };
});

/** Called after any wallpaper change so the accent follows the new picture. */
function refreshTheme(reason = '') {
  themeCacheKey = '';
  themeCacheValue = null;
  const theme = activeTheme(store.get());
  if (reason) writeLog('theme', `${reason} -> ${theme.primary} (${theme.source})`);
  send('theme:changed', { theme, mode: store.get().ui?.themeMode === 'custom' ? 'custom' : 'auto' });
  return theme;
}

// --- Wallpaper Engine (Steam 431960) -------------------------------------
handle('we:detect', () => {
  const info = wallpaperEngine.detect();
  const items = info.installed || info.workshopRoots.length ? wallpaperEngine.library({ limit: 0, force: true }) : [];
  return {
    ok: true,
    installed: info.installed,
    exe: info.exe,
    dir: info.dir,
    roots: info.workshopRoots,
    count: items.length,
    dynamic: items.filter((it) => it.dynamic).length,
  };
});

handle('we:library', ({ limit = 40, refresh = false } = {}) => {
  const info = wallpaperEngine.detect();
  const items = wallpaperEngine.library({ limit, force: Boolean(refresh) });
  const current = wallpaperEngine.current();
  const active = store.get().wallpaper || {};
  return {
    ok: true,
    installed: info.installed,
    exe: info.exe,
    roots: info.workshopRoots,
    items: wallpaperEngine.decorate(items),
    current,
    activeId: active.weId || '',
    total: wallpaperEngine.library({ limit: 0, force: false }).length,
    scannedAt: Date.now(),
  };
});

/** Use a Wallpaper Engine project as the launcher background. */
handle('we:apply', ({ id, file } = {}) => {
  const library = wallpaperEngine.library({ limit: 0 });
  const item = id ? library.find((it) => it.id === String(id)) : null;
  const project = item || (file ? wallpaperEngine.readProject(path.dirname(String(file)), '') : null);
  if (!project) return { ok: false, error: '没有找到这个 Wallpaper Engine 项目' };
  const resolved = wallpaperEngine.resolve(project);
  if (!resolved) return { ok: false, error: '这个壁纸没有可用的预览图或视频' };
  // Scene / web projects need WE's own materials + fonts to look right; point
  // the scene bridge at the installed assets folder before the first render.
  const engineInfo = wallpaperEngine.detect();
  if (engineInfo.dir) sceneStore.setAssetsDir(path.join(engineInfo.dir, 'assets'));
  const settings = store.save({
    wallpaper: {
      enabled: true,
      source: 'we',
      file: '',
      weId: project.id,
      weFile: resolved.file,
      weDir: resolved.dir || project.dir || '',
      wePreview: resolved.previewPath || project.previewPath || '',
      weTitle: project.title,
      weKind: resolved.kind,
    },
  });
  writeLog('wallpaper', `we applied ${project.id} (${resolved.kind})`);
  send('wallpaper:changed', snapshotState().wallpaper);
  refreshTheme(`we ${project.id}`);
  return { ok: true, wallpaper: snapshotState().wallpaper, settings, state: snapshotState() };
});

/** Ask Wallpaper Engine itself to play the project on the desktop. */
handle('we:open-in-engine', ({ id } = {}) => {
  const library = wallpaperEngine.library({ limit: 0 });
  const item = id ? library.find((it) => it.id === String(id)) : null;
  if (!item) return { ok: false, error: '没有找到这个 Wallpaper Engine 项目' };
  const res = wallpaperEngine.openInEngine(item.mainPath);
  return { ...res, id: item.id };
});


// --- silent launch detection ---
handle('launch:silent-plan', async ({ repo } = {}) => {
  const settings = store.get();
  const target = repo || settings.ui?.selectedRepo;
  const adapter = adapterFor(target);
  const entry = settings.installed?.[target];
  if (!adapter) return { ok: false, error: '没有该仓库的适配配置' };
  if (!entry) return { ok: false, error: '该仓库尚未部署' };
  const override = settings.launch?.silentOverrides?.[target];
  const plan = override && override.exe
    ? { ok: true, strategy: 'manual', exe: override.exe, args: override.argsTemplate || ['{gameExe}'], note: '用户自定义的静默入口' }
    : adapter?.launch?.verified
      // A verified contract is the program and argv that already ran on a real
      // machine; report it instead of probing for a wrapper script to run.
      ? { ok: true, strategy: 'contract', exe: adapter.launch.exe, args: adapter.launch.argsTemplate || [], note: '随包附带的启动契约（真机验证过）' }
      : await detectSilentPlan({ portDir: entry.portDir, exe: entry.exe, adapter });
  return { ok: true, plan, summary: formatPlan(plan) };
});

handle('launch:set-silent', ({ repo, exe, argsTemplate } = {}) => {
  const target = String(repo || store.get().ui?.selectedRepo || '');
  if (!target) return { ok: false, error: '没有选择仓库' };
  const settings = store.get();
  const overrides = { ...(settings.launch?.silentOverrides || {}) };
  if (!exe) delete overrides[target];
  else overrides[target] = { exe: String(exe), argsTemplate: Array.isArray(argsTemplate) ? argsTemplate : ['{gameExe}'] };
  const next = store.save({ launch: { silentOverrides: overrides } });
  writeLog('launch', `silent override ${target}: ${exe || '(cleared)'}`);
  return { ok: true, settings: next };
});

// --- project icons ---
handle('icons:bulk', async ({ force = false } = {}) => {
  const projects = catalog.projects();
  const map = await icons.bulk(projects, { force: Boolean(force) });
  writeLog('icon', `bulk ${Object.keys(map).length}/${projects.length}`);
  return { ok: true, icons: map, stats: icons.stats(projects), projects: catalog.projects() };
});

handle('icons:cached', () => {
  const projects = catalog.projects();
  return { ok: true, icons: icons.cachedMap(projects), stats: icons.stats(projects) };
});

// --- news feed ---
handle('news:feed', ({ limit = 8, days = 14 } = {}) => {
  const feed = buildFeed(catalog.dashboard, { limit, days });
  return { ok: true, ...feed };
});

// --- update checking ---
async function applyUpdatesInBackground(repos) {
  for (const repo of repos) {
    const settings = store.get();
    const adapter = registry.get(repo);
    if (!adapter?.deployable) continue;
    const job = jobs.create('deploy', `静默更新 ${repo}`, { repo, silent: true });
    try {
      const next = await deployPort({
        job,
        adapter,
        catalog,
        store,
        deployRoot: settings.deployRoot || path.join(DATA_DIR, 'ports'),
        downloadsDir: path.join(DATA_DIR, 'downloads'),
        proxy: explicitProxy(settings.cloud?.proxy),
        preferGithub: true,
      });
      await handleVersionChange(adapter, next, job);
      job.finish('done', next);
      const last = store.get().updates?.lastResult;
      if (last) {
        const updates = (last.updates || []).filter((u) => u.repo !== repo);
        store.save({ updates: { lastResult: { ...last, updates, summary: formatUpdateSummary(updates) } } });
        send('updates:changed', store.get().updates.lastResult);
      }
      send('ports:changed', { installed: store.get().installed });
      writeLog('updates', `silent update done: ${repo} ${next.version}`);
    } catch (err) {
      job.log(err.message, 'err');
      job.finish('failed', null, err);
      writeLog('updates', `silent update failed: ${repo} ${err.message}`);
    }
  }
}

let updateTimer = null;

/** Re-arm the periodic release sweep; interval changes take effect immediately. */
function scheduleUpdateTimer() {
  if (updateTimer) {
    clearInterval(updateTimer);
    updateTimer = null;
  }
  const cfg = store.get().updates || {};
  if (cfg.autoCheck === false) return;
  const minutes = Math.max(5, Number(cfg.intervalMinutes) || 60);
  updateTimer = setInterval(() => {
    checkForUpdates({ silent: false }).catch((err) => writeLog('updates', `scheduled check failed: ${err.message}`));
  }, minutes * 60000);
  if (updateTimer.unref) updateTimer.unref();
  writeLog('updates', `timer armed: every ${minutes} min`);
}

async function checkForUpdates({ force = false, silent = false } = {}) {
  const settings = store.get();
  if (!force && !shouldCheck(settings)) {
    return { ok: true, skipped: true, ...(settings.updates?.lastResult || { updates: [] }) };
  }
  const installed = Object.values(settings.installed || {}).filter((e) => e && e.repo && e.source !== 'adopt');
  const releasesByRepo = {};
  const concurrency = 3;
  let index = 0;
  const worker = async () => {
    while (index < installed.length) {
      const entry = installed[index];
      index += 1;
      try {
        const res = await catalog.release(entry.repo, { force: Boolean(force) });
        releasesByRepo[entry.repo] = res.ok ? res.releases : null;
      } catch (err) {
        releasesByRepo[entry.repo] = null;
        writeLog('updates', `${entry.repo}: ${err.message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, installed.length)) }, worker));
  const plan = planUpdates({ installed: settings.installed || {}, releasesByRepo });
  const result = {
    checkedAt: new Date().toISOString(),
    updates: plan.updates,
    checked: plan.checked,
    skipped: plan.skipped,
    summary: formatUpdateSummary(plan.updates),
  };
  store.save({ updates: { lastCheckAt: result.checkedAt, lastResult: result } });
  writeLog('updates', `checked=${result.checked} updates=${result.updates.length} skipped=${result.skipped}`);
  if (!silent) send('updates:changed', result);
  if (settings.updates?.autoApply && result.updates.length) {
    applyUpdatesInBackground(result.updates.map((u) => u.repo));
  }
  return { ok: true, ...result };
}

handle('updates:check', (opts = {}) => checkForUpdates(opts));

handle('updates:apply', async ({ repo } = {}) => {
  if (!repo) return { ok: false, error: '缺少仓库名' };
  const settings = store.get();
  const entry = settings.installed?.[repo];
  if (!entry) return { ok: false, error: '该仓库没有安装记录' };
  const adapter = registry.get(repo);
  if (!adapter?.deployable) return { ok: false, error: adapter?.skipReason || '该仓库没有可部署产物' };
  const job = jobs.create('deploy', `更新 ${repo}`, { repo });
  deployPort({
    job,
    adapter,
    catalog,
    store,
    deployRoot: settings.deployRoot || path.join(DATA_DIR, 'ports'),
    downloadsDir: path.join(DATA_DIR, 'downloads'),
    proxy: explicitProxy(settings.cloud?.proxy),
    preferGithub: true,
  })
    .then(async (next) => {
      await handleVersionChange(adapter, next, job);
      job.finish('done', next);
      send('ports:changed', { installed: store.get().installed });
      const last = store.get().updates?.lastResult;
      if (last) {
        const updates = (last.updates || []).filter((u) => u.repo !== repo);
        store.save({ updates: { lastResult: { ...last, updates, summary: formatUpdateSummary(updates) } } });
        send('updates:changed', store.get().updates.lastResult);
      }
    })
    .catch((err) => {
      job.log(err.message, 'err');
      job.finish('failed', null, err);
    });
  return { ok: true, job: job.snapshot() };
});

handle('settings:open-data-dir', async () => {
  await shell.openPath(DATA_DIR);
  return { ok: true };
});

handle('settings:open-log', async () => {
  const file = path.join(LOG_DIR, 'launcher.log');
  if (fs.existsSync(file)) await shell.openPath(file);
  return { ok: true };
});

// --- dialogs ---
handle('dialog:pick-directory', async ({ title, defaultPath } = {}) => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: title || '选择文件夹',
    defaultPath: defaultPath || store.get().gameDir || undefined,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
  return { ok: true, path: res.filePaths[0] };
});

handle('dialog:pick-file', async ({ title, defaultPath, filters } = {}) => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: title || '选择文件',
    defaultPath: defaultPath || undefined,
    filters: filters || [{ name: '可执行文件', extensions: ['exe'] }],
    properties: ['openFile'],
  });
  if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
  return { ok: true, path: res.filePaths[0] };
});

// --- game folder ---
handle('game:detect', ({ dir } = {}) => {
  const target = dir || store.get().gameDir;
  if (!target) return { ok: false, error: '请先选择游戏目录' };
  if (!fs.existsSync(target)) return { ok: false, error: '目录不存在' };
  const exe = findGameExe(target);
  if (!exe) return { ok: false, error: '该目录内没有找到游戏主程序（game_scarlett_master.exe 等）' };
  const patch = { gameDir: target, gameExe: exe };
  // if the port's own config points elsewhere, keep it in sync (VIctory reads victory.toml)
  const installed = store.get().installed || {};
  store.save(patch);
  const info = {
    dir: target,
    exe,
    files: fs.readdirSync(target, { withFileTypes: true }).length,
    hasRpf: fs.readdirSync(target).some((f) => /\.rpf$/i.test(f)),
    installedCount: Object.keys(installed).length,
  };
  writeLog('game', `dir=${target} exe=${path.basename(exe)}`);
  return { ok: true, ...info, state: snapshotState() };
});

/**
 * Search the local drives for a game dump. Used by "自动查找游戏目录" in settings
 * so a user who does not remember where the dump lives still gets going.
 */
handle('game:find', ({ maxDepth = 2, timeoutMs = 15000 } = {}) => {
  const res = findGameDirs({ maxDepth, timeoutMs });
  // A previously used VIctory port remembers the dump in victory.toml.
  const known = new Set(res.found);
  for (const entry of Object.values(store.get().installed || {})) {
    const dir = readVictoryToml(entry.portDir || '');
    if (dir && !known.has(dir)) {
      known.add(dir);
      res.found.unshift(dir);
    }
  }
  const candidates = res.found.map((dir) => {
    const exe = findGameExe(dir);
    let rpfCount = 0;
    let bytes = 0;
    try {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isFile() && /\.rpf$/i.test(entry.name)) {
          rpfCount += 1;
          bytes += fs.statSync(path.join(dir, entry.name)).size;
        }
      }
    } catch {
      /* ignore */
    }
    return { dir, exe, rpfCount, bytes };
  });
  writeLog('game', `find visited=${res.visited} found=${candidates.length} timedOut=${res.timedOut}`);
  return { ok: true, candidates, visited: res.visited, timedOut: res.timedOut };
});

handle('game:scan', ({ dir } = {}) => {
  const target = dir || store.get().gameDir;
  if (!target || !fs.existsSync(target)) return { ok: false, error: '目录不存在' };
  const entries = fs.readdirSync(target, { withFileTypes: true });
  const exes = entries.filter((e) => e.isFile() && /\.exe$/i.test(e.name)).map((e) => e.name);
  const rpf = entries.filter((e) => e.isFile() && /\.rpf$/i.test(e.name));
  const sizeBytes = rpf.reduce((sum, e) => {
    try {
      return sum + fs.statSync(path.join(target, e.name)).size;
    } catch {
      return sum;
    }
  }, 0);
  return {
    ok: true,
    exes,
    rpfCount: rpf.length,
    rpfBytes: sizeBytes,
    detected: findGameExe(target),
  };
});

// --- cloud / catalogue ---
handle('cloud:refresh', async ({ force } = {}) => {
  const res = await loadDashboard({ force: force !== false });
  if (!res.ok) return { ok: false, error: res.error };
  return {
    ok: true,
    cached: res.cached,
    stale: res.stale,
    generatedAt: res.payload.generatedAt || '',
    stats: res.payload.stats || null,
    projects: catalog.projects(),
  };
});

handle('catalog:list', async ({ refresh } = {}) => {
  if (!catalog.dashboard || refresh) {
    const res = await loadDashboard({ force: false });
    if (!res.ok && !catalog.dashboard) {
      return { ok: false, error: res.error, projects: [], adapters: registry.meta() };
    }
  }
  return {
    ok: true,
    projects: catalog.projects(),
    adapters: registry.meta(),
    generatedAt: catalog.dashboard?.generatedAt || '',
    stats: catalog.dashboard?.stats || null,
  };
});

handle('catalog:release', async ({ repo, force } = {}) => {
  if (!repo) return { ok: false, error: '缺少仓库名' };
  const res = await catalog.release(repo, { force: Boolean(force) });
  if (!res.ok) return { ok: false, error: res.reason };
  const adapter = registry.get(repo);
  return {
    ok: true,
    releases: res.releases,
    recommended: pickAsset(pickRelease(res.releases)?.assets || [], adapter),
    cached: res.cached,
  };
});

handle('cloud:install-adapters', async ({ url } = {}) => {
  const target = url || store.get().cloud?.adaptersUrl;
  if (!target) return { ok: false, error: '未配置远程适配清单地址' };
  const payload = await getJson(target);
  if (payload.status < 200 || payload.status >= 300) return { ok: false, error: `HTTP ${payload.status}` };
  const meta = await registry.installRemote(target, async () => payload.json);
  catalog.adapters = registry.list();
  catalog.index = new Map(catalog.adapters.map((a) => [a.repo.toLowerCase(), a]));
  store.save({ cloud: { adaptersUrl: target } });
  return { ok: true, adapters: meta, projects: catalog.projects() };
});

handle('cloud:clear-adapters', () => {
  registry.clearRemote();
  catalog.adapters = registry.list();
  catalog.index = new Map(catalog.adapters.map((a) => [a.repo.toLowerCase(), a]));
  return { ok: true, adapters: registry.meta(), projects: catalog.projects() };
});

// --- deploy ---
handle('deploy:start', async ({ repo } = {}) => {
  if (!repo) return { ok: false, error: '缺少仓库名' };
  const adapter = registry.get(repo);
  const settings = store.get();
  if (!adapter) {
    return { ok: false, error: `该仓库没有适配配置：${repo}`, skipped: true };
  }
  if (!adapter.deployable) {
    return { ok: false, error: adapter.skipReason || '该仓库没有可部署的构建产物', skipped: true };
  }
  const job = jobs.create('deploy', `部署 ${repo}`, { repo });
  deployPort({
    job,
    adapter,
    catalog,
    store,
    deployRoot: settings.deployRoot || path.join(DATA_DIR, 'ports'),
    downloadsDir: path.join(DATA_DIR, 'downloads'),
    proxy: explicitProxy(settings.cloud?.proxy),
  })
    .then(async (entry) => {
      await handleVersionChange(adapter, entry, job);
      job.finish('done', entry);
      send('ports:changed', { installed: store.get().installed });
      // Learn how to run the freshly deployed port in the background; a failure
      // here must never turn a good deploy into a failed one.
      detectPortProfile(repo, { force: true }).then((res) => {
        if (res.ok) send('ports:profile', { repo, profile: res.profile });
      }).catch(() => {});
    })
    .catch((err) => {
      job.log(err.message, 'err');
      job.finish('failed', null, err);
    });
  return { ok: true, job: job.snapshot() };
});

handle('deploy:cancel', ({ jobId } = {}) => ({ ok: jobs.cancel(jobId) }));

handle('deploy:remove', async ({ repo } = {}) => {
  const settings = store.get();
  const entry = settings.installed?.[repo];
  if (!entry) return { ok: false, error: '该仓库没有安装记录' };
  if (entry.portDir && fs.existsSync(entry.portDir)) {
    const ok = await rmrf(entry.portDir);
    if (!ok) return { ok: false, error: '删除失败，文件可能被占用（请先关闭游戏）' };
  }
  store.unmarkInstalled(repo);
  return { ok: true, installed: store.get().installed };
});

handle('deploy:open-dir', async ({ repo } = {}) => {
  const entry = store.get().installed?.[repo];
  if (!entry || !fs.existsSync(entry.portDir)) return { ok: false, error: '目录不存在' };
  await shell.openPath(entry.portDir);
  return { ok: true };
});

handle('deploy:adopt', async ({ repo, dir } = {}) => {
  // Point the launcher at an existing hand-built checkout (e.g. G:\启动器\VIctory-NVIDIA-main).
  if (!repo || !dir) return { ok: false, error: '参数不完整' };
  if (!fs.existsSync(dir)) return { ok: false, error: '目录不存在' };
  const adapter = registry.get(repo);
  const candidates = [];
  const push = (p) => {
    if (p && fs.existsSync(p) && /\.exe$/i.test(p)) candidates.push(p);
  };
  const wanted = adapter?.launch?.exe;
  if (wanted) push(path.join(dir, wanted));
  for (const rel of ['target/release', 'target/debug', '.', 'bin', 'build', 'dist']) {
    const base = path.join(dir, rel);
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base)) {
      if (/\.exe$/i.test(name) && /victory|scarlett|gta|leonida|runtime|launcher/i.test(name)) {
        push(path.join(base, name));
      }
    }
  }
  if (!candidates.length) return { ok: false, error: '该目录内没有找到可执行文件（请先构建）' };
  const exe = candidates[0];
  const entry = {
    repo,
    portDir: dir,
    exe: path.relative(dir, exe).split(path.sep).join('/'),
    version: 'local',
    deployedAt: new Date().toISOString(),
    sizeBytes: dirSize(dir),
    adapterId: adapter?.id || '',
    source: 'adopt',
  };
  store.markInstalled(entry);
  // An adopted checkout is exactly the case detection exists for: no manifest
  // knows where this build's entry point is, so learn it now.
  const detected = await detectPortProfile(repo, { force: true });
  return { ok: true, entry, profile: detected.profile, installed: store.get().installed };
});

// --- auto adaptation (port profiles) ---
// Everything below is what makes "adapt every repository at once" possible: the
// launcher reads each deployed port's own layout, --help grammar and embedded
// environment names instead of waiting for a hand-written manifest entry.

handle('profile:detect', async ({ repo, deep = true, force = true } = {}) => {
  const target = repo || store.get().ui?.selectedRepo;
  if (!target) return { ok: false, error: '没有选择仓库' };
  const res = await detectPortProfile(target, { deep, force });
  if (!res.ok) return res;
  return { ok: true, profile: res.profile, effective: summarizeAdapter(adapterFor(target)) };
});

handle('profile:detect-all', async ({ deep = true, force = true } = {}) => {
  const job = jobs.create('profile', '探测全部端口');
  job.log('开始探测已部署端口的启动方式…');
  const results = await detectAllProfiles({ deep, force });
  for (const r of results) {
    job.log(`${r.ok ? '✓' : '✗'} ${r.repo}${r.profile ? `  置信度 ${Math.round(r.profile.confidence * 100)}%  ${r.profile.entry}` : `  ${r.error || ''}`}`, r.ok ? 'info' : 'warn');
  }
  const okCount = results.filter((r) => r.ok).length;
  job.finish('done', { total: results.length, ok: okCount });
  return { ok: true, results, total: results.length, detected: okCount };
});

handle('profile:list', () => {
  const settings = store.get();
  const installed = store.installedList();
  const list = installed.map((entry) => {
    const profile = profiles.get(entry.repo);
    const fresh = profile ? profiles.isFresh(entry.repo, entry.portDir) : false;
    const declared = registry.get(entry.repo);
    return {
      repo: entry.repo,
      installedAt: entry.deployedAt,
      version: entry.version,
      // A stale profile is still worth showing: it tells the user what the last
      // probe found and that it predates the current detector, rather than
      // pretending the port was never looked at.
      profile: fresh ? profile : profile || null,
      stale: Boolean(profile) && !fresh,
      adapter: summarizeAdapter(adapterFor(entry.repo)),
      declared: summarizeAdapter(declared),
    };
  });
  return { ok: true, profiles: list, selected: settings.ui?.selectedRepo || '' };
});

handle('profile:clear', ({ repo } = {}) => {
  const target = repo || store.get().ui?.selectedRepo;
  if (!target) return { ok: false, error: '没有选择仓库' };
  profiles.remove(target);
  return { ok: true, removed: target };
});

handle('profile:override', ({ repo, launch } = {}) => {
  // Manual escape hatch: pin argv/env by hand when detection guesses wrong.
  const target = String(repo || store.get().ui?.selectedRepo || '');
  if (!target) return { ok: false, error: '没有选择仓库' };
  const current = profiles.get(target);
  if (!current) return { ok: false, error: '还没有探测结果，请先探测一次' };
  const next = { ...current, launch: { ...current.launch, ...(launch || {}) }, manual: true };
  profiles.set(target, next);
  return { ok: true, profile: next };
});

// --- source checkouts (clones) ---
// Some ports ship only a shell and expect to sit inside their own checkout
// (AnyXboxX). The launcher can remember that folder, or unpack an archive the
// user picked, and then point the port at it through its documented variable.
handle('clone:status', ({ repo } = {}) => {
  const target = String(repo || store.get().ui?.selectedRepo || '');
  if (!target) return { ok: false, error: '没有选择仓库' };
  return { ok: true, clone: cloneView(target) };
});

handle('clone:pick', async ({ repo, dir } = {}) => {
  const target = String(repo || store.get().ui?.selectedRepo || '');
  if (!target) return { ok: false, error: '没有选择仓库' };
  const requirement = cloneRequirement(target, adapterFor(target));
  if (!requirement?.marker) return { ok: false, error: '该仓库不需要 clone 目录' };
  let picked = dir;
  if (!picked) {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: `选择 ${requirement.label} 目录（包含 ${requirement.marker}）`,
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
    picked = res.filePaths[0];
  }
  const root = rememberClone({ repo: target, dir: picked, settings: store.get() });
  if (!root) {
    return {
      ok: false,
      error: `该目录里没有 ${requirement.marker}，不是 ${requirement.label}`,
    };
  }
  const clones = { ...(store.get().clones || {}) };
  clones[target] = { dir: root, marker: requirement.marker, source: 'picked', addedAt: new Date().toISOString() };
  store.save({ clones });
  writeLog('clone', `${target}: ${root}`);
  return { ok: true, clone: cloneView(target) };
});

handle('clone:extract', async ({ repo, archive } = {}) => {
  const target = String(repo || store.get().ui?.selectedRepo || '');
  if (!target) return { ok: false, error: '没有选择仓库' };
  const requirement = cloneRequirement(target, adapterFor(target));
  if (!requirement?.marker) return { ok: false, error: '该仓库不需要 clone 目录' };
  let picked = archive;
  if (!picked) {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: `选择 ${requirement.label} 压缩包（zip）`,
      filters: [{ name: 'zip 压缩包', extensions: ['zip'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths.length) return { ok: false, canceled: true };
    picked = res.filePaths[0];
  }
  const job = jobs.create('clone', `解压 ${requirement.label}`, { repo: target });
  const res = await extractClone({
    repo: target,
    archive: picked,
    dataDir: DATA_DIR,
    adapter: adapterFor(target),
    onData: (chunk) => job.log(String(chunk).trim(), 'debug'),
  }).catch((err) => ({ ok: false, error: err.message }));
  if (!res.ok) {
    job.log(res.error, 'err');
    job.finish('failed', null, new Error(res.error));
    return { ok: false, error: res.error };
  }
  const clones = { ...(store.get().clones || {}) };
  clones[target] = { dir: res.dir, marker: requirement.marker, source: 'archive', addedAt: new Date().toISOString() };
  store.save({ clones });
  job.log(`clone 就绪：${res.dir}`, 'info');
  job.finish('done', { dir: res.dir });
  writeLog('clone', `${target}: extracted ${picked} -> ${res.dir}`);
  return { ok: true, clone: cloneView(target), job: job.snapshot() };
});

handle('clone:clear', ({ repo } = {}) => {
  const target = String(repo || store.get().ui?.selectedRepo || '');
  if (!target) return { ok: false, error: '没有选择仓库' };
  const clones = { ...(store.get().clones || {}) };
  delete clones[target];
  store.save({ clones });
  return { ok: true, clone: cloneView(target) };
});

// --- precompile ---
handle('precompile:start', async ({ repo, cacheDir } = {}) => {
  const settings = store.get();
  const target = repo || settings.ui?.selectedRepo;
  const entry = settings.installed?.[target];
  if (!entry) return { ok: false, error: '请先部署或指定该仓库' };
  const adapter = adapterFor(target);
  const support = precompileSupport(adapter);
  if (!support.supported) return { ok: false, error: support.reason, skipped: true };
  const job = jobs.create('precompile', `预编译 ${target}`, { repo: target });
  const dir = cacheDir || portCacheDir(settings, target);
  runPrecompile({
    job,
    adapter,
    settings,
    installed: entry,
    gameExe: settings.gameExe || findGameExe(settings.gameDir),
    cacheDir: dir,
    repo: target,
  })
    .then((res) => {
      store.save({ stats: { lastPrecompileAt: new Date().toISOString() } });
      job.finish('done', res);
    })
    .catch((err) => {
      job.log(err.message, 'err');
      job.finish(job.cancelled ? 'cancelled' : 'failed', null, err);
    });
  return { ok: true, job: job.snapshot() };
});

handle('precompile:clear', async ({ repo, cacheDir } = {}) => {
  const settings = store.get();
  const target = cacheDir || portCacheDir(settings, repo || settings.ui?.selectedRepo);
  if (!target || !fs.existsSync(target)) return { ok: false, error: '缓存目录不存在' };
  const ok = await rmrf(target);
  ensureDir(target);
  return ok ? { ok: true, cacheDir: target } : { ok: false, error: '清理失败（文件可能被占用）' };
});

handle('precompile:info', ({ repo } = {}) => {
  const settings = store.get();
  const target = repo || settings.ui?.selectedRepo;
  const adapter = adapterFor(target);
  const support = precompileSupport(adapter);
  const cacheDir = portCacheDir(settings, target);
  let bytes = 0;
  try {
    bytes = dirSize(cacheDir);
  } catch {
    /* ignore */
  }
  // Show the user the exact command line this panel is about to run, with the
  // placeholders already filled in. The template alone ("shaders {gameDir}
  // --jobs {jobs}") leaves people guessing what actually gets executed.
  let command = '';
  if (support.supported) {
    try {
      const plan = buildPrecompileArgs({
        adapter,
        settings,
        installed: settings.installed?.[target] || {},
        gameExe: settings.gameExe || findGameExe(settings.gameDir),
        cacheDir,
        repo: target,
      });
      command = [path.basename(plan.exe), ...plan.args].join(' ');
    } catch {
      /* preview is best-effort */
    }
  }
  return {
    ok: true,
    supported: support.supported,
    reason: support.reason,
    cacheDir,
    cacheBytes: bytes,
    sharedDir: resolveCacheDir(settings),
    mode: settings.precompile?.cacheMode || 'shared',
    preload: adapter?.preload || null,
    command,
  };
});

// --- launch ---
handle('launch:build', ({ repo } = {}) => {
  const settings = store.get();
  const target = repo || settings.ui?.selectedRepo;
  const adapter = adapterFor(target);
  const entry = settings.installed?.[target];
  if (!adapter) return { ok: false, error: '没有该仓库的适配配置' };
  if (!adapter.deployable) return { ok: false, error: adapter.skipReason || '该仓库没有可直接部署的产物，已跳过' };
  if (!entry) return { ok: false, error: '请先部署该仓库' };
  const gameExe = settings.gameExe || findGameExe(settings.gameDir);
  if (!gameExe) return { ok: false, error: '请先在设置中选择游戏目录' };
  try {
    const built = buildLaunch({ adapter, settings, installed: entry, gameExe, cacheDir: portCacheDir(settings, target) });
    const env = { ...built.env, ...cloneEnvFor(target) };
    // Report the program the adapter targets, not the file the archive happened
    // to contain: for a port whose shell is a GUI (Kelvaroq.exe) the preview
    // must name the CLI that actually takes these arguments.
    const exe = resolvePortExe(adapter, entry) || path.join(entry.portDir, entry.exe);
    return { ok: true, args: built.args, env, notes: built.notes, exe };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

handle('launch:start', async ({ repo, skipPrecompile } = {}) => {
  const settings = store.get();
  const target = repo || settings.ui?.selectedRepo;
  const adapter = adapterFor(target);
  const entry = settings.installed?.[target];
  if (!adapter) return { ok: false, error: '没有该仓库的适配配置' };
  if (!adapter.deployable) return { ok: false, error: adapter.skipReason || '该仓库没有可直接部署的产物，已跳过' };
  if (!entry) return { ok: false, error: '该仓库尚未部署，请先点击“部署”' };
  // One copy of a port at a time. A launcher that keeps starting itself (or a
  // user who double-clicks) would otherwise leave several engines fighting over
  // the same game folder.
  if (settings.launch?.singleInstance !== false) {
    const running = jobs.active().find((j) => j.kind === 'launch' && j.meta?.repo === target);
    if (running) return { ok: false, error: `${target} 已经在运行了，先关掉它再启动` };
  }
  // Ports that ship only a shell (AnyXboxX) must be told where their checkout is.
  const clone = cloneView(target);
  if (clone.needed && !clone.ok) {
    return {
      ok: false,
      error: `${target} 需要一个 ${clone.label} 才能启动：请选择 clone 目录，或从压缩包解压`,
      needsClone: clone,
    };
  }
  // A checkout without a built engine cannot start: its shell would run cargo,
  // and cargo needs the MSVC linker that most players do not have installed.
  const engineState = cloneEngineFor(target);
  if (clone?.needed && clone.ok && engineState && !engineState.ok) {
    return {
      ok: false,
      error: `${target} 的 clone 里还没有编译好的引擎，启动外壳会触发 cargo 编译并失败：请先在这个 clone 里构建一次，或换一个自带引擎的 clone`,
      needsCloneBuild: engineState,
    };
  }
  const gameExe = settings.gameExe || findGameExe(settings.gameDir);
  if (!gameExe) return { ok: false, error: '请先在设置中选择游戏目录（包含 game_scarlett_master.exe）' };
  const cacheDir = portCacheDir(settings, target);

  const job = jobs.create('launch', `启动 ${target}`, { repo: target });
  const go = async () => {
    if (settings.precompile?.onLaunch && !skipPrecompile && precompileSupport(adapter).supported) {
      job.log('启动前预编译已开启，先预热着色器…');
      try {
        await runPrecompile({ job, adapter, settings, installed: entry, gameExe, cacheDir, repo: target });
        store.save({ stats: { lastPrecompileAt: new Date().toISOString() } });
      } catch (err) {
        job.log(`预编译失败，继续启动：${err.message}`, 'warn');
      }
    }
    // Some ports ship a GUI shell in front of the real engine. When the user
    // allows it, look for the engine and start that directly.
    let silentPlan = null;
    // A checkout that already holds a built engine can start it directly: that
    // is the whole job of ports like AnyXboxX, whose shell would otherwise sit
    // there waiting for a PLAY click we cannot make for the user.
    const engine = cloneEngineFor(target);
    if (engine?.ok) {
      silentPlan = {
        ok: true,
        strategy: 'clone-engine',
        exe: engine.exe,
        args: engine.argsTemplate,
        note: engine.note,
      };
      job.log(`clone 里已有预编译引擎，直接启动它：${engine.exe}`);
    } else if (settings.launch?.silent !== false) {
      const override = settings.launch?.silentOverrides?.[target];
      if (override && override.exe) {
        silentPlan = { ok: true, strategy: 'manual', exe: override.exe, args: override.argsTemplate || ['{gameExe}'], note: '用户自定义的静默入口' };
      } else if (adapter?.launch?.verified) {
        // The shipped contract already names the program and its argv. Probing
        // here would find the wrapper scripts ports ship next to the real
        // engine and could swap in a command line nobody verified.
        job.log('该端口使用随包附带的启动契约，跳过静默入口探测');
      } else {
        try {
          silentPlan = await detectSilentPlan({ portDir: entry.portDir, exe: entry.exe, adapter });
        } catch (err) {
          job.log(`静默入口探测失败，使用图形界面：${err.message}`, 'warn');
        }
      }
      if (silentPlan?.ok) job.log(`静默启动已启用：${silentPlan.exe}`);
      else if (silentPlan) job.log(`未找到静默入口，改用图形界面（${silentPlan.reason || '未知'}）`, 'warn');
    }
    // A checkout engine expects to run from its own build folder, not from the
    // port folder the shell lives in.
    const launchCwd = engine?.ok ? path.dirname(engine.exe) : undefined;
    const res = startPort({
      job,
      adapter,
      settings,
      installed: entry,
      gameExe,
      cacheDir,
      cwd: launchCwd,
      silentPlan,
      extraEnv: cloneEnvFor(target),
    });
    store.save({ stats: { launches: (settings.stats?.launches || 0) + 1, lastLaunchAt: new Date().toISOString() } });
    return res;
  };
  go().catch((err) => {
    job.log(err.message, 'err');
    job.finish('failed', null, err);
  });
  return { ok: true, job: job.snapshot() };
});

handle('job:cancel', ({ jobId } = {}) => ({ ok: jobs.cancel(jobId) }));
handle('job:list', () => ({ ok: true, jobs: jobs.active() }));

handle('shell:open-external', async ({ url } = {}) => {
  if (!/^https?:/i.test(String(url || ''))) return { ok: false, error: '只允许打开 http(s) 链接' };
  await shell.openExternal(url);
  return { ok: true };
});

handle('shell:show-item', ({ path: p } = {}) => {
  if (!p || !fs.existsSync(p)) return { ok: false, error: '路径不存在' };
  shell.showItemInFolder(p);
  return { ok: true };
});

// ------------------------------------------------------------------- boot ---
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    app.setAppUserModelId('top.ramirinko.viallinonelauncher');
    // Stream allow-listed Wallpaper Engine files to the renderer.
    protocol.handle(SCHEME, (request) => media.handle(request));
    protocol.handle(SCENE_SCHEME, (request) => sceneStore.handle(request));
    ensureGameDefaults();
    syncSceneAssets();
    createWindow();
    if (store.get().ui?.minimizeToTray) createTray();
    writeLog('app', `started ${app.getVersion()} data=${DATA_DIR}`);
    // Warm the catalogue in the background; the UI renders from cache first.
    loadDashboard({ force: false }).then(() => {
      send('catalog:updated', { ok: true });
      // Release tracking runs after the catalogue so installed ports are known.
      if (store.get().updates?.autoCheck) {
        setTimeout(() => {
          checkForUpdates({ silent: false }).catch((err) => writeLog('updates', `auto check failed: ${err.message}`));
        }, 4000);
        scheduleUpdateTimer();
      }
    });
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('before-quit', () => {
    quitting = true;
    if (updateTimer) clearInterval(updateTimer);
    jobs.cancelAll();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
