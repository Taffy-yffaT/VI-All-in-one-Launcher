'use strict';
/**
 * Persistent settings + installed-port registry.
 * A single JSON document, written atomically, kept under the launcher data dir.
 */
const fs = require('fs');
const path = require('path');
const { ensureDir } = require('./lib/paths');

const SCHEMA_VERSION = 5;

function defaults(dataDir) {
  return {
    schema: SCHEMA_VERSION,
    // --- game ---
    gameDir: '',
    gameExe: '',
    // --- deployment ---
    deployRoot: path.join(dataDir, 'ports'),
    // --- launch parameters (shared by every adapter unless it overrides them) ---
    params: {
      res: '1440',
      dlss: 'quality',
      framegen: 0,
      fgType: 'auto',
      fps: 1000,
      seriesS: false,
      framegenReady: false,
      extraSets: [], // [{name:'VICTORY_X', value:'1', enabled:true}]
      extraArgs: [],
    },
    // --- precompile / shader cache ---
    precompile: {
      onLaunch: false, // run the port's precompile step before every launch
      cacheMode: 'shared', // 'shared' = one cache folder for every port, 'perPort' = one each
      cacheDir: '', // absolute path, empty = <dataDir>/cache
      jobs: 0, // 0 = let the port decide (all cores)
      mode: 'auto', // 'auto' | 'used' | 'all'
      extraArgs: [],
      clearOnVersionChange: true,
    },
    // --- cloud control ---
    cloud: {
      dashboardUrl: 'https://vi.ramirinko.top/api/dashboard',
      adaptersUrl: '', // optional remote adapter override (JSON, same shape as resources/adapters.json)
      manifestTtlMinutes: 360,
      proxy: '',
      token: '',
      autoRefresh: true,
    },
    // --- ui ---
    ui: {
      selectedRepo: '',
      lastView: 'home',
      minimizeToTray: false,
      closeToTray: false,
      theme: 'pink',
      themeMode: 'auto', // 'auto' samples the wallpaper, 'custom' uses themeAccent
      themeAccent: '',
      scale: 1, // 0.8 – 1.2, applied with webContents.setZoomFactor
    },
    // --- launch ---
    launch: {
      silent: true, // prefer a headless entry point when the port ships one
      silentOverrides: {}, // repo -> { exe, argsTemplate } manual overrides
      singleInstance: true, // refuse to start a second copy of the same port
    },
    // --- source checkouts ---
    // Some ports ship only a shell (anyxboxx-launcher.exe) and need the repo
    // clone around them. repo -> { dir, marker, addedAt, source }
    clones: {},
    // --- wallpaper ---
    wallpaper: {
      enabled: false,
      source: 'none', // none | file (copied image) | we (Wallpaper Engine project)
      file: '', // absolute path of the copied image inside <dataDir>/wallpapers
      weId: '', // Wallpaper Engine workshop id, when source === 'we'
      weFile: '', // absolute path of the WE media file (mp4 / scene.pkg)
      weTitle: '',
      weKind: '', // video | image
      dim: 38, // 0–90, dark scrim over the image
      blur: 0, // 0–24 px
      glass: true, // translucent panels / buttons on top of the image
    },
    // --- updates (GitHub release tracking) ---
    updates: {
      autoCheck: true,
      intervalMinutes: 60,
      autoApply: false, // silently re-deploy when a newer release is found
      lastCheckAt: '',
      lastResult: null, // { checkedAt, updates: [...] } kept for the UI
    },
    // --- registry ---
    installed: {}, // repo -> { repo, portDir, exe, version, deployedAt, sizeBytes, adapterId, source }
    stats: { launches: 0, lastLaunchAt: '', lastPrecompileAt: '' },
    seenVersions: {}, // repo -> adapter/version fingerprint used for "needs precompile"
  };
}

function deepMerge(base, patch) {
  if (Array.isArray(base) || Array.isArray(patch)) return patch === undefined ? base : patch;
  if (typeof base !== 'object' || base === null) return patch === undefined ? base : patch;
  if (typeof patch !== 'object' || patch === null) return base;
  const out = { ...base };
  for (const key of Object.keys(patch)) {
    out[key] = deepMerge(base[key], patch[key]);
  }
  return out;
}

class Store {
  constructor(dataDir) {
    this.dataDir = ensureDir(dataDir);
    this.file = path.join(this.dataDir, 'settings.json');
    this.data = this.load();
  }

  load() {
    const base = defaults(this.dataDir);
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      const merged = deepMerge(base, parsed);
      merged.schema = SCHEMA_VERSION;
      return merged;
    } catch {
      return base;
    }
  }

  get() {
    return this.data;
  }

  save(patch) {
    if (patch && typeof patch === 'object') {
      this.data = deepMerge(this.data, patch);
    }
    this.data.schema = SCHEMA_VERSION;
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
    return this.data;
  }

  reset() {
    this.data = defaults(this.dataDir);
    this.save({});
    return this.data;
  }

  // --- registry helpers -------------------------------------------------
  installedList() {
    return Object.values(this.data.installed || {});
  }

  markInstalled(entry) {
    this.data.installed = this.data.installed || {};
    this.data.installed[entry.repo] = entry;
    this.save({});
    return entry;
  }

  unmarkInstalled(repo) {
    if (this.data.installed) delete this.data.installed[repo];
    this.save({});
  }
}

module.exports = { Store, defaults, SCHEMA_VERSION };
