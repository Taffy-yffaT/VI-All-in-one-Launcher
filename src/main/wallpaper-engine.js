'use strict';
/**
 * Wallpaper Engine integration.
 *
 * Wallpaper Engine (Steam app 431960) keeps its library in
 *   <steam library>/steamapps/workshop/content/431960/<workshop id>/
 * and each project folder carries a `project.json` plus a `preview.jpg|gif`
 * and the actual media file (`scene.pkg` for scenes, `*.mp4` for videos).
 *
 * The launcher only reads those files: video wallpapers can be played directly
 * in the launcher window (muted, looping), scene wallpapers cannot be rendered
 * outside Wallpaper Engine, so we fall back to their preview image and offer a
 * button that asks Wallpaper Engine itself to play the scene on the desktop.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const APP_ID = '431960';
const VIDEO_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv']);
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp']);
const MAX_PROJECTS = 400;

function fileExt(file) {
  return path.extname(String(file || '')).toLowerCase();
}

function isVideo(file) {
  return VIDEO_EXT.has(fileExt(file));
}

function isImage(file) {
  return IMAGE_EXT.has(fileExt(file));
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return '';
  }
}

/** Read `"path"  "C:\\SteamLibrary"` entries out of libraryfolders.vdf. */
function parseLibraryFolders(text) {
  const out = [];
  const re = /"path"\s+"([^"]+)"/gi;
  let m;
  while ((m = re.exec(text))) {
    const value = m[1].replace(/\\\\/g, '\\');
    if (value && !out.includes(value)) out.push(value);
  }
  return out;
}

function steamRoots() {
  const roots = new Set();
  const fromRegistry = () => {
    try {
      const out = execFileSync('reg.exe', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], {
        encoding: 'utf8',
        timeout: 4000,
        windowsHide: true,
      });
      const m = out.match(/SteamPath\s+REG_SZ\s+(.+)/i);
      if (m) return m[1].trim();
    } catch {
      /* ignore */
    }
    return '';
  };
  const reg = fromRegistry();
  if (reg) roots.add(reg);
  for (const guess of [
    'C:\\Program Files (x86)\\Steam',
    'C:\\Program Files\\Steam',
    'D:\\Steam',
    'D:\\SteamLibrary',
    'E:\\Steam',
    'E:\\SteamLibrary',
    'F:\\SteamLibrary',
    'G:\\SteamLibrary',
  ]) {
    if (fs.existsSync(guess)) roots.add(guess);
  }
  return [...roots];
}

function registryInstallPath() {
  try {
    const out = execFileSync('reg.exe', ['query', 'HKCU\\Software\\WallpaperEngine', '/v', 'installPath'], {
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true,
    });
    const m = out.match(/installPath\s+REG_SZ\s+(.+)/i);
    if (m) return m[1].trim();
  } catch {
    /* ignore */
  }
  return '';
}

class WallpaperEngine {
  constructor({ log, media } = {}) {
    this.log = log || (() => {});
    this.media = media || null;
    this.memo = { at: 0, data: null };
    this.ttl = 20000;
  }

  /** `{ installed, exe, dir, configFile, workshopRoots, user }` */
  detect() {
    const exe = registryInstallPath();
    let dir = '';
    if (exe && fs.existsSync(exe)) dir = path.dirname(exe);
    if (!dir) {
      for (const root of steamRoots()) {
        for (const name of ['wallpaper_engine', 'Wallpaper Engine', 'wallpaper engine']) {
          const guess = path.join(root, 'steamapps', 'common', name);
          if (fs.existsSync(path.join(guess, 'wallpaper64.exe'))) {
            dir = guess;
            break;
          }
        }
        if (dir) break;
      }
    }
    const roots = new Set();
    for (const steam of steamRoots()) {
      const candidate = path.join(steam, 'steamapps', 'workshop', 'content', APP_ID);
      if (fs.existsSync(candidate)) roots.add(candidate);
      const vdf = path.join(steam, 'steamapps', 'libraryfolders.vdf');
      if (fs.existsSync(vdf)) {
        for (const lib of parseLibraryFolders(readText(vdf))) {
          const other = path.join(lib, 'steamapps', 'workshop', 'content', APP_ID);
          if (fs.existsSync(other)) roots.add(other);
        }
      }
    }
    // The install directory itself implies one library root even when Steam's
    // vdf is unreadable.
    if (dir) {
      const lib = path.resolve(dir, '..', '..', '..');
      const candidate = path.join(lib, 'workshop', 'content', APP_ID);
      if (fs.existsSync(candidate)) roots.add(candidate);
    }
    return {
      installed: Boolean(dir),
      exe: dir ? path.join(dir, 'wallpaper64.exe') : '',
      dir,
      configFile: dir ? path.join(dir, 'config.json') : '',
      workshopRoots: [...roots],
      user: os.userInfo().username || process.env.USERNAME || '',
    };
  }

  readConfig(info) {
    const file = info.configFile;
    if (!file || !fs.existsSync(file)) return null;
    try {
      return JSON.parse(readText(file) || 'null');
    } catch (err) {
      this.log(`config parse failed: ${err.message}`);
      return null;
    }
  }

  /** Per-user section of config.json (WE stores one block per Windows user). */
  userConfig(info, config) {
    if (!config) return null;
    const names = [info.user, 'defaultuser1', 'Administrator'].filter(Boolean);
    for (const name of names) {
      if (config[name] && typeof config[name] === 'object') return config[name];
    }
    // Fall back to the first block that actually has wallpaper state.
    for (const value of Object.values(config)) {
      if (value && typeof value === 'object' && value.general?.wallpaperconfig) return value;
    }
    return null;
  }

  /** Monitor map from config: `{ Monitor0: { file, local } }`. */
  selected(info, config) {
    const user = this.userConfig(info, config);
    const map = user?.general?.wallpaperconfig?.selectedwallpapers;
    return map && typeof map === 'object' ? map : {};
  }

  projectFromMedia(file, roots) {
    const abs = path.resolve(String(file || ''));
    const id = path.basename(path.dirname(abs));
    const root = roots.find((r) => abs.toLowerCase().startsWith(r.toLowerCase() + path.sep));
    return { id, root: root || '', dir: path.dirname(abs), mainPath: abs };
  }

  /** Read one project folder into a UI-friendly record. */
  readProject(dir, root) {
    const projectFile = path.join(dir, 'project.json');
    if (!fs.existsSync(projectFile)) return null;
    let project;
    try {
      project = JSON.parse(readText(projectFile) || 'null');
    } catch {
      return null;
    }
    if (!project || typeof project !== 'object') return null;

    let names = [];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return null;
    }

    const declared = typeof project.file === 'string' ? project.file : '';
    let mainName = declared && names.includes(declared) ? declared : '';
    if (!mainName) {
      mainName =
        names.find((n) => VIDEO_EXT.has(fileExt(n))) ||
        names.find((n) => n === 'scene.pkg') ||
        names.find((n) => /\.(pkg|json)$/i.test(n) && !/^project\.json$/i.test(n)) ||
        '';
    }
    const previewName =
      (typeof project.preview === 'string' && names.includes(project.preview) && project.preview) ||
      names.find((n) => /^preview\.(jpe?g|png|gif|webp|bmp)$/i.test(n)) ||
      names.find((n) => IMAGE_EXT.has(fileExt(n))) ||
      '';

    const mainPath = mainName ? path.join(dir, mainName) : '';
    const previewPath = previewName ? path.join(dir, previewName) : '';
    let bytes = 0;
    let mtimeMs = 0;
    try {
      const stat = fs.statSync(mainPath || projectFile);
      bytes = stat.size;
      mtimeMs = stat.mtimeMs;
    } catch {
      /* ignore */
    }

    const type = String(project.type || '').toLowerCase();
    const dynamic = isVideo(mainPath);
    return {
      id: path.basename(dir),
      root,
      dir,
      title: String(project.title || path.basename(dir)).trim(),
      type: type || (dynamic ? 'video' : 'scene'),
      dynamic,
      mainPath,
      mainName,
      previewPath,
      bytes,
      mtimeMs,
      workshopUrl: /^\d+$/.test(path.basename(dir))
        ? `https://steamcommunity.com/sharedfiles/filedetails/?id=${path.basename(dir)}`
        : '',
    };
  }

  /** All installed wallpapers, current ones first. */
  library({ limit = 24, force = false } = {}) {
    const now = Date.now();
    if (!force && this.memo.data && now - this.memo.at < this.ttl) {
      return limit ? this.memo.data.items.slice(0, limit) : this.memo.data.items;
    }
    const info = this.detect();
    const config = this.readConfig(info);
    const selectedMap = this.selected(info, config);
    const selectedFiles = Object.values(selectedMap)
      .map((v) => (v && typeof v === 'object' ? v.file : ''))
      .filter(Boolean)
      .map((f) => path.resolve(String(f)).toLowerCase());

    const items = [];
    const seen = new Set();
    for (const root of info.workshopRoots) {
      let names = [];
      try {
        names = fs.readdirSync(root);
      } catch {
        continue;
      }
      for (const name of names.slice(0, MAX_PROJECTS)) {
        const dir = path.join(root, name);
        const item = this.readProject(dir, root);
        if (!item || seen.has(item.id)) continue;
        seen.add(item.id);
        item.current = selectedFiles.includes(item.mainPath.toLowerCase());
        items.push(item);
      }
    }

    items.sort((a, b) => {
      if (a.current !== b.current) return a.current ? -1 : 1;
      return b.mtimeMs - a.mtimeMs;
    });

    this.memo = { at: now, data: { info, items } };
    return limit ? items.slice(0, limit) : items;
  }

  /** Wallpapers Wallpaper Engine is playing right now, per monitor. */
  current() {
    const info = this.detect();
    const config = this.readConfig(info);
    const map = this.selected(info, config);
    const library = this.library({ limit: 0, force: true });
    const out = [];
    for (const [monitor, value] of Object.entries(map)) {
      const file = value && typeof value === 'object' ? value.file : '';
      if (!file) continue;
      const abs = path.resolve(String(file));
      const hit = library.find((it) => it.mainPath.toLowerCase() === abs.toLowerCase());
      const project = hit || this.projectFromMedia(abs, info.workshopRoots);
      out.push({
        monitor,
        file: abs,
        id: project.id,
        title: hit ? hit.title : path.basename(abs),
        dynamic: isVideo(abs),
        item: hit || null,
      });
    }
    return out;
  }

  /** Attach protocol URLs (thumbnails / playable media) to a record. */
  decorate(items) {
    if (!this.media) return items;
    return items.map((item) => ({
      ...item,
      thumbUrl: item.previewPath ? this.media.urlFor(item.previewPath) : '',
      mediaUrl: item.mainPath && isVideo(item.mainPath) ? this.media.urlFor(item.mainPath) : '',
      previewIsVideo: isVideo(item.previewPath),
    }));
  }

  /**
   * What the launcher should render for this wallpaper.
   *
   * `kind: 'scene'` means the project is a Wallpaper Engine scene / web page:
   * there is no single media file to hand to a <video>, the launcher renders it
   * with the bundled webwallgl engine instead (see `scene-store.js`).
   */
  resolve(item) {
    if (!item) return null;
    if (isVideo(item.mainPath)) {
      return { kind: 'video', file: item.mainPath, weId: item.id, weTitle: item.title, source: 'we' };
    }
    const type = String(item.type || '').toLowerCase();
    const sceneLike =
      type === 'scene' ||
      type === 'web' ||
      type === 'application' ||
      /\.pkg$/i.test(item.mainName || '');
    if (sceneLike) {
      return {
        kind: type === 'web' ? 'web' : 'scene',
        file: item.mainPath,
        dir: item.dir,
        weId: item.id,
        weTitle: item.title,
        weType: type,
        previewPath: item.previewPath,
        source: 'we',
      };
    }
    if (item.previewPath && fs.existsSync(item.previewPath)) {
      return { kind: 'image', file: item.previewPath, weId: item.id, weTitle: item.title, source: 'we' };
    }
    return null;
  }

  /** Ask Wallpaper Engine to play a project on the desktop. */
  openInEngine(file) {
    const info = this.detect();
    if (!info.installed) return { ok: false, error: '没有找到 Wallpaper Engine 的安装目录' };
    const target = String(file || '');
    if (!target || !fs.existsSync(target)) return { ok: false, error: '壁纸文件不存在' };
    try {
      const { spawn } = require('child_process');
      const child = spawn(info.exe, ['-control', 'openWallpaper', '-file', target], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      this.log(`open in engine: ${target}`);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
}

module.exports = {
  WallpaperEngine,
  parseLibraryFolders,
  steamRoots,
  registryInstallPath,
  isVideo,
  isImage,
  APP_ID,
};
