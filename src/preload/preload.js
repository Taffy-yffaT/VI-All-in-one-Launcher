'use strict';
/**
 * Preload — the only bridge between the renderer and the main process.
 * Everything is explicit: no remote module, no node in the renderer.
 */
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel, payload) => ipcRenderer.invoke(channel, payload);

/** Subscribe helper that returns an unsubscribe function. */
function on(channel, handler) {
  const listener = (_event, payload) => handler(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('launcher', {
  version: process.env.npm_package_version || '',
  platform: process.platform,

  state: () => invoke('app:state'),
  paths: () => invoke('app:paths'),

  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
    close: () => ipcRenderer.send('window:close'),
    onState: (handler) => on('window:state', handler),
  },

  settings: {
    get: () => invoke('settings:get'),
    save: (patch) => invoke('settings:save', patch),
    reset: () => invoke('settings:reset'),
    openDataDir: () => invoke('settings:open-data-dir'),
    openLog: () => invoke('settings:open-log'),
  },

  dialog: {
    pickDirectory: (opts) => invoke('dialog:pick-directory', opts),
    pickFile: (opts) => invoke('dialog:pick-file', opts),
  },

  game: {
    detect: (opts) => invoke('game:detect', opts),
    scan: (opts) => invoke('game:scan', opts),
    find: (opts) => invoke('game:find', opts),
  },

  catalog: {
    list: (opts) => invoke('catalog:list', opts),
    release: (opts) => invoke('catalog:release', opts),
    onUpdated: (handler) => on('catalog:updated', handler),
  },

  cloud: {
    refresh: (opts) => invoke('cloud:refresh', opts),
    installAdapters: (opts) => invoke('cloud:install-adapters', opts),
    clearAdapters: () => invoke('cloud:clear-adapters'),
  },

  deploy: {
    start: (opts) => invoke('deploy:start', opts),
    cancel: (opts) => invoke('deploy:cancel', opts),
    remove: (opts) => invoke('deploy:remove', opts),
    openDir: (opts) => invoke('deploy:open-dir', opts),
    adopt: (opts) => invoke('deploy:adopt', opts),
    onPortsChanged: (handler) => on('ports:changed', handler),
  },

  precompile: {
    start: (opts) => invoke('precompile:start', opts),
    clear: (opts) => invoke('precompile:clear', opts),
    info: (opts) => invoke('precompile:info', opts),
  },

  launch: {
    start: (opts) => invoke('launch:start', opts),
    build: (opts) => invoke('launch:build', opts),
    silentPlan: (opts) => invoke('launch:silent-plan', opts),
    setSilent: (opts) => invoke('launch:set-silent', opts),
  },

  jobs: {
    cancel: (opts) => invoke('job:cancel', opts),
    list: () => invoke('job:list'),
    onStart: (handler) => on('job:start', handler),
    onLog: (handler) => on('job:log', handler),
    onProgress: (handler) => on('job:progress', handler),
    onEnd: (handler) => on('job:end', handler),
  },

  profile: {
    detect: (opts) => invoke('profile:detect', opts),
    detectAll: (opts) => invoke('profile:detect-all', opts),
    list: () => invoke('profile:list'),
    clear: (opts) => invoke('profile:clear', opts),
    override: (opts) => invoke('profile:override', opts),
    onDetected: (handler) => on('ports:profile', handler),
  },

  // A port that ships only a shell (AnyXboxX) needs its source checkout.
  clone: {
    status: (opts) => invoke('clone:status', opts),
    pick: (opts) => invoke('clone:pick', opts),
    extract: (opts) => invoke('clone:extract', opts),
    clear: (opts) => invoke('clone:clear', opts),
  },

  shell: {
    openExternal: (opts) => invoke('shell:open-external', opts),
    showItem: (opts) => invoke('shell:show-item', opts),
  },

  ui: {
    setScale: (opts) => invoke('ui:set-scale', opts),
    previewScale: (opts) => invoke('ui:preview-scale', opts),
  },

  // Accent palette sampled from the active wallpaper.
  theme: {
    get: () => invoke('theme:get'),
    set: (opts) => invoke('theme:set', opts),
    onChange: (handler) => on('theme:changed', handler),
  },

  wallpaper: {
    pick: () => invoke('wallpaper:pick'),
    set: (opts) => invoke('wallpaper:set', opts),
    clear: () => invoke('wallpaper:clear'),
    onChange: (handler) => on('wallpaper:changed', handler),
  },

  // Wallpaper Engine (Steam app 431960) — reads the local workshop library.
  we: {
    detect: () => invoke('we:detect'),
    library: (opts) => invoke('we:library', opts),
    apply: (opts) => invoke('we:apply', opts),
    openInEngine: (opts) => invoke('we:open-in-engine', opts),
  },

  icons: {
    bulk: (opts) => invoke('icons:bulk', opts),
    cached: () => invoke('icons:cached'),
    onChange: (handler) => on('icons:changed', handler),
  },

  news: {
    feed: (opts) => invoke('news:feed', opts),
  },

  updates: {
    check: (opts) => invoke('updates:check', opts),
    apply: (opts) => invoke('updates:apply', opts),
    onChange: (handler) => on('updates:changed', handler),
  },
});
