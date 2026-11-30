'use strict';
/**
 * Custom wallpaper support.
 *
 * The renderer is sandboxed with `connect-src 'none'` and cannot read files, so
 * the main process copies the picked image into `<dataDir>/wallpapers/` and
 * exposes it to the UI as a data: URL (allowed by `img-src data:`).
 *
 * Keeping the copy means the wallpaper survives the user moving or deleting the
 * original file, and it lets us normalise the extension for the MIME type.
 */
const fs = require('fs');
const path = require('path');
const { ensureDir } = require('./lib/paths');

const MAX_BYTES = 24 * 1024 * 1024;
const ALLOWED = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.bmp', 'image/bmp'],
]);

const EXT_FOR_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
};

function mimeForFile(file) {
  return ALLOWED.get(path.extname(String(file || '')).toLowerCase()) || '';
}

class WallpaperStore {
  constructor({ dataDir, log }) {
    this.dir = ensureDir(path.join(dataDir, 'wallpapers'));
    this.log = log || (() => {});
    this.memo = new Map(); // file -> { url, bytes }
  }

  /** Absolute path of the active wallpaper, or '' when unset/missing. */
  resolve(file) {
    const text = String(file || '').trim();
    if (!text) return '';
    const full = path.isAbsolute(text) ? text : path.join(this.dir, text);
    if (!fs.existsSync(full)) return '';
    if (!mimeForFile(full)) return '';
    return full;
  }

  /** `{ url, bytes, name }` for the UI, or null when there is no wallpaper. */
  info(file) {
    const full = this.resolve(file);
    if (!full) return null;
    try {
      const stat = fs.statSync(full);
      if (stat.size > MAX_BYTES) return null;
      const cached = this.memo.get(full);
      if (cached && cached.mtimeMs === stat.mtimeMs) {
        return { url: cached.url, bytes: stat.size, name: path.basename(full) };
      }
      const mime = mimeForFile(full);
      const url = `data:${mime};base64,${fs.readFileSync(full).toString('base64')}`;
      this.memo.set(full, { url, mtimeMs: stat.mtimeMs });
      return { url, bytes: stat.size, name: path.basename(full) };
    } catch (err) {
      this.log('wallpaper', `read failed: ${err.message}`);
      return null;
    }
  }

  /**
   * Copy the picked image into the data directory. Returns the stored file name
   * (relative, so the settings stay portable) plus its info.
   */
  adopt(sourceFile) {
    const src = String(sourceFile || '');
    if (!src) throw new Error('没有选择图片');
    if (!fs.existsSync(src)) throw new Error('图片不存在');
    const ext = path.extname(src).toLowerCase();
    const mime = mimeForFile(src);
    if (!mime) throw new Error(`不支持的图片格式：${ext || '未知'}（支持 png / jpg / webp / gif / bmp）`);
    const stat = fs.statSync(src);
    if (stat.size > MAX_BYTES) throw new Error(`图片太大（${Math.round(stat.size / 1024 / 1024)} MB），请选择 24 MB 以内的图片`);

    // Drop the previous wallpaper so the folder never accumulates junk.
    this.clearFiles();
    const name = `wallpaper${EXT_FOR_MIME[mime] || ext}`;
    const dest = path.join(this.dir, name);
    fs.copyFileSync(src, dest);
    this.memo.delete(dest);
    this.log('wallpaper', `adopted ${src} -> ${dest} (${stat.size} B)`);
    return { file: name, info: this.info(name) };
  }

  clearFiles() {
    try {
      for (const name of fs.readdirSync(this.dir)) {
        try {
          fs.unlinkSync(path.join(this.dir, name));
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
    this.memo.clear();
  }
}

module.exports = { WallpaperStore, mimeForFile, ALLOWED };
