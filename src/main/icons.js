'use strict';
/**
 * Project icons.
 *
 * The engineering catalogue on vi.ramirinko.top gives every project a picture:
 * either a hand-picked logo (`/assets/logos/<owner>__<name>.png`, only a dozen
 * projects have one) or the GitHub owner avatar (`/assets/repository-avatars/<owner>`,
 * served without a file extension). Both are same-origin paths, so we resolve
 * them against the dashboard URL and cache the bytes on disk.
 *
 * The renderer runs under a strict CSP with `connect-src 'none'`, so it can
 * never fetch these itself — the main process hands out data: URLs instead.
 */
const fs = require('fs');
const path = require('path');
const { ensureDir } = require('./lib/paths');
const { request } = require('./lib/net');

const TTL_MS = 7 * 24 * 60 * 60 * 1000; // avatars change rarely
const MAX_BYTES = 2 * 1024 * 1024;

const LOGO_RE = /^\/assets\/logos\/[A-Za-z0-9_.-]+\.(?:png|jpe?g|webp)$/i;
const AVATAR_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/[A-Za-z0-9_.-]{1,100}$/;

function slug(repo) {
  return String(repo || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
}

function siteOrigin(dashboardUrl) {
  try {
    const url = new URL(dashboardUrl || 'https://vi.ramirinko.top/api/dashboard');
    return url.origin;
  } catch {
    return 'https://vi.ramirinko.top';
  }
}

function extFromType(type) {
  const text = String(type || '').toLowerCase();
  if (text.includes('png')) return '.png';
  if (text.includes('jpeg') || text.includes('jpg')) return '.jpg';
  if (text.includes('webp')) return '.webp';
  if (text.includes('svg')) return '.svg';
  return '.png';
}

/** Resolve the best icon URL for a project, mirroring the site's own fallback. */
function iconUrl(project, dashboardUrl) {
  const origin = siteOrigin(dashboardUrl);
  const logo = String(project?.logo || '');
  if (logo && LOGO_RE.test(logo)) return { url: origin + logo, kind: 'logo' };
  const repo = String(project?.repo || '');
  if (AVATAR_RE.test(repo)) {
    const owner = repo.split('/')[0].toLowerCase();
    return { url: `${origin}/assets/repository-avatars/${owner}`, kind: 'avatar' };
  }
  return null;
}

class IconStore {
  constructor({ dataDir, log, proxy = null, dashboardUrl = '' }) {
    this.dir = ensureDir(path.join(dataDir, 'cache', 'icons'));
    this.log = log || (() => {});
    this.proxy = proxy;
    this.dashboardUrl = dashboardUrl || 'https://vi.ramirinko.top/api/dashboard';
    this.memo = new Map(); // repo -> data URL (or '' when known-missing)
    this.inflight = new Map();
  }

  setCloud({ proxy = null, dashboardUrl = '' } = {}) {
    if (proxy !== undefined) this.proxy = proxy;
    if (dashboardUrl) this.dashboardUrl = dashboardUrl;
  }

  /** Absolute cache path for a repo; the extension is discovered on download. */
  cachedPath(repo) {
    const base = path.join(this.dir, slug(repo));
    for (const ext of ['.png', '.jpg', '.webp', '.svg']) {
      const candidate = base + ext;
      if (fs.existsSync(candidate)) return candidate;
    }
    return '';
  }

  readDataUrl(repo) {
    if (this.memo.has(repo)) return this.memo.get(repo);
    const file = this.cachedPath(repo);
    if (!file) return '';
    try {
      const buf = fs.readFileSync(file);
      const ext = path.extname(file).toLowerCase();
      const mime = ext === '.jpg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : ext === '.svg' ? 'image/svg+xml' : 'image/png';
      const url = `data:${mime};base64,${buf.toString('base64')}`;
      this.memo.set(repo, url);
      return url;
    } catch {
      return '';
    }
  }

  isFresh(repo) {
    const file = this.cachedPath(repo);
    if (!file) return false;
    try {
      return Date.now() - fs.statSync(file).mtimeMs < TTL_MS;
    } catch {
      return false;
    }
  }

  /**
   * Make sure a single project icon is on disk. Never throws: a missing icon is
   * a cosmetic problem, not a reason to break the catalogue.
   */
  async ensure(project, { force = false } = {}) {
    const repo = String(project?.repo || '');
    if (!repo) return '';
    if (!force && this.isFresh(repo)) return this.readDataUrl(repo);
    if (this.inflight.has(repo)) return this.inflight.get(repo);

    const job = (async () => {
      const target = iconUrl(project, this.dashboardUrl);
      if (!target) {
        this.memo.set(repo, '');
        return '';
      }
      try {
        const res = await request(target.url, {
          proxy: this.proxy,
          timeoutMs: 15000,
          headers: { accept: 'image/*' },
        });
        if (res.status !== 200 || !res.buffer || !res.buffer.length) {
          this.memo.set(repo, '');
          return '';
        }
        if (res.buffer.length > MAX_BYTES) {
          this.memo.set(repo, '');
          return '';
        }
        const ext = extFromType(res.headers?.['content-type']);
        const file = path.join(this.dir, slug(repo) + ext);
        fs.writeFileSync(file, res.buffer);
        this.memo.delete(repo);
        return this.readDataUrl(repo);
      } catch (err) {
        this.log('icon', `failed ${repo}: ${err.message}`);
        this.memo.set(repo, '');
        return '';
      } finally {
        this.inflight.delete(repo);
      }
    })();

    this.inflight.set(repo, job);
    return job;
  }

  /** Warm the cache for a whole catalogue; resolves to { repo: dataUrl }. */
  async bulk(projects, { force = false, concurrency = 6, onProgress } = {}) {
    const list = Array.from(projects || []).filter((p) => p && p.repo);
    const out = {};
    let index = 0;
    let done = 0;
    const worker = async () => {
      while (index < list.length) {
        const project = list[index];
        index += 1;
        const url = await this.ensure(project, { force });
        if (url) out[project.repo] = url;
        done += 1;
        if (onProgress) onProgress(done, list.length);
      }
    };
    const workers = Array.from({ length: Math.max(1, Math.min(concurrency, list.length)) }, worker);
    await Promise.all(workers);
    return out;
  }

  /** Cached icons only — instant, used when the catalogue renders from cache. */
  cachedMap(projects) {
    const out = {};
    for (const project of projects || []) {
      const repo = String(project?.repo || '');
      if (!repo) continue;
      const url = this.readDataUrl(repo);
      if (url) out[repo] = url;
    }
    return out;
  }

  clear() {
    this.memo.clear();
    try {
      for (const name of fs.readdirSync(this.dir)) fs.unlinkSync(path.join(this.dir, name));
    } catch {
      /* ignore */
    }
  }

  stats(projects) {
    let count = 0;
    for (const project of projects || []) if (this.cachedPath(project.repo)) count += 1;
    return { dir: this.dir, cached: count, total: (projects || []).length };
  }
}

module.exports = { IconStore, iconUrl, slug };
