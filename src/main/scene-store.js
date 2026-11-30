'use strict';
/**
 * Scene wallpaper bridge (`we-scene://`).
 *
 * Wallpaper Engine scene wallpapers are not video files: a `scene.pkg` holds a
 * serialised scene graph plus shaders, textures and particle systems, and the
 * WE runtime turns it into a WebGL frame every 16 ms. We reuse the MIT-licensed
 * `webwallgl` engine (the same one the DSH wallpaper plugin uses) to render it
 * inside an offscreen <iframe>, so scene / web wallpapers animate in the
 * launcher instead of falling back to a static preview.
 *
 * Everything the renderer needs lives behind one private scheme:
 *
 *   we-scene://local/scene.html          the renderer page (our adapter)
 *   we-scene://local/engine/*.js         the vendored webwallgl bundle
 *   we-scene://local/project/<tok>/<rel> one workshop project folder
 *   we-scene://local/api/local-assets…   WE's own assets/ (textures + fonts)
 *
 * Serving the project files from the *same* origin as the page is what makes
 * `webwallgl`'s `httpSource()` work unchanged: it fetches `${base}/project.json`
 * and `${base}/scene.pkg` with plain `fetch()`, and the page CSP can stay at
 * `connect-src 'self'`.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SCHEME = 'we-scene';
const HOST = 'local';
const ASSETS_ROOT_ID = 'we-assets';
const MAX_ASSET_BYTES = 512 * 1024 * 1024;

const MIME = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.pkg', 'application/octet-stream'],
  ['.tex', 'application/octet-stream'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.bmp', 'image/bmp'],
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.mov', 'video/quicktime'],
  ['.m4v', 'video/mp4'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
]);

function mimeFor(file) {
  return MIME.get(path.extname(String(file || '')).toLowerCase()) || 'application/octet-stream';
}

function notFound(message = 'not found') {
  return new Response(message, { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

/** True when `child` really sits inside `parent` (case-insensitive on Windows). */
function inside(parent, child) {
  const a = path.resolve(parent).toLowerCase();
  const b = path.resolve(child).toLowerCase();
  return b === a || b.startsWith(a + path.sep);
}

class SceneStore {
  constructor({ log, staticRoot, assetsDir } = {}) {
    this.log = log || (() => {});
    this.staticRoot = staticRoot || '';
    this.assetsDir = '';
    this.tokens = new Map(); // token -> project dir
    this.dirs = new Map(); // project dir -> token
    this.materialCache = { at: 0, names: [] };
    if (assetsDir) this.setAssetsDir(assetsDir);
  }

  /** WE's own `assets/` folder (textures + fonts), or '' when unavailable. */
  setAssetsDir(dir) {
    const next = dir && fs.existsSync(path.join(dir, 'materials')) ? dir : '';
    if (next !== this.assetsDir) this.materialCache = { at: 0, names: [] };
    this.assetsDir = next;
    return this.assetsDir;
  }

  /** Stable opaque token for a project folder. */
  tokenFor(dir) {
    const abs = path.resolve(String(dir || ''));
    if (!abs || !fs.existsSync(abs)) return '';
    let token = this.dirs.get(abs);
    if (!token) {
      token = crypto.createHash('sha1').update(abs).digest('hex').slice(0, 20);
      this.dirs.set(abs, token);
      this.tokens.set(token, abs);
    }
    return token;
  }

  /** `httpSource()` base URL for a project folder. */
  projectUrl(dir) {
    const token = this.tokenFor(dir);
    return token ? `${SCHEME}://${HOST}/project/${token}` : '';
  }

  /** Full page URL for the offscreen scene renderer. */
  sceneUrl({ dir, type = 'scene', fit = 'cover', fps = 30, dpr = 0, localAssets = '1' } = {}) {
    const token = this.tokenFor(dir);
    if (!token) return '';
    const q = new URLSearchParams();
    q.set('base', `${SCHEME}://${HOST}/project/${token}`);
    q.set('type', String(type || 'scene'));
    q.set('fit', String(fit || 'cover'));
    q.set('fps', String(fps || 30));
    q.set('dpr', String(dpr || 0));
    q.set('localAssets', String(localAssets || '0'));
    return `${SCHEME}://${HOST}/scene.html?${q.toString()}`;
  }

  serveFile(file, mime) {
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile()) return notFound();
      if (stat.size > MAX_ASSET_BYTES) return notFound('file too large');
      const body = fs.readFileSync(file);
      return new Response(body, {
        status: 200,
        headers: {
          'Content-Type': mime || mimeFor(file),
          'Content-Length': String(body.length),
          'Cache-Control': 'no-cache',
        },
      });
    } catch {
      return notFound();
    }
  }

  /** Static page assets: index.html, scene.js, engine/*. */
  staticRequest(rel) {
    if (!this.staticRoot) return notFound();
    const clean = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean || clean.includes('..')) return notFound();
    const file = path.join(this.staticRoot, clean);
    if (!inside(this.staticRoot, file)) return notFound();
    return this.serveFile(file);
  }

  /** `/api/local-assets` → the roots handshake `webwallgl` probes for. */
  assetsRoot() {
    if (!this.assetsDir) {
      return new Response(JSON.stringify({ ok: false, roots: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' },
      });
    }
    return new Response(JSON.stringify({ ok: true, roots: [{ id: ASSETS_ROOT_ID }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' },
    });
  }

  /** Every `materials/**\/*.tex` name, without extension, posix separators. */
  materialNames() {
    if (!this.assetsDir) return [];
    const now = Date.now();
    if (now - this.materialCache.at < 60000) return this.materialCache.names;
    const names = [];
    const walk = (dir, prefix, depth) => {
      if (depth > 4) return;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          walk(path.join(dir, entry.name), rel, depth + 1);
        } else if (/\.tex$/i.test(entry.name)) {
          names.push(rel.replace(/\.tex$/i, ''));
        }
      }
    };
    walk(path.join(this.assetsDir, 'materials'), '', 0);
    names.sort();
    this.materialCache = { at: now, names };
    return names;
  }

  /** `/api/local-assets/<id>/...` — WE's own textures and fonts. */
  assetsRequest(rest) {
    if (!this.assetsDir) return notFound();
    const parts = String(rest || '').split('/');
    const rootId = parts.shift();
    if (rootId !== ASSETS_ROOT_ID) return notFound();
    const tail = parts.join('/');
    if (!tail) return this.assetsRoot();
    if (tail === 'materials/index.json') {
      const names = this.materialNames();
      return new Response(JSON.stringify({ names }), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' },
      });
    }
    const file = path.join(this.assetsDir, ...parts);
    if (!inside(this.assetsDir, file)) return notFound();
    return this.serveFile(file);
  }

  /** `/project/<token>/<rel>` — one workshop project folder. */
  projectRequest(rest) {
    const parts = String(rest || '').split('/');
    const token = parts.shift();
    const dir = this.tokens.get(token);
    if (!dir) return notFound();
    const rel = parts.join('/');
    if (!rel) return notFound();
    const file = path.join(dir, ...parts);
    if (!inside(dir, file)) return notFound();
    return this.serveFile(file);
  }

  /** `protocol.handle` callback. */
  async handle(request) {
    let url;
    try {
      url = new URL(request.url);
    } catch {
      return notFound();
    }
    if (url.protocol !== `${SCHEME}:` || url.host !== HOST) return notFound();
    const pathname = decodeURIComponent(url.pathname);
    if (pathname === '/' || pathname === '/scene.html') return this.staticRequest('index.html');
    if (pathname.startsWith('/engine/')) return this.staticRequest(pathname.slice(1));
    if (pathname === '/api/local-assets' || pathname === '/api/local-assets/') return this.assetsRoot();
    if (pathname.startsWith('/api/local-assets/')) {
      return this.assetsRequest(pathname.slice('/api/local-assets/'.length));
    }
    if (pathname.startsWith('/project/')) return this.projectRequest(pathname.slice('/project/'.length));
    if (pathname === '/diag') {
      // The renderer page reports engine diagnostics through a 1x1 image
      // request; log them instead of failing the load.
      const msg = url.searchParams.get('msg') || '';
      if (msg) this.log(`page: ${msg}`);
      return new Response(Buffer.alloc(0), { status: 200, headers: { 'Content-Type': 'image/gif' } });
    }
    return this.staticRequest(pathname.slice(1));
  }

  clear() {
    this.tokens.clear();
    this.dirs.clear();
  }
}

/** Must run before `app.whenReady()`. */
function registerScenePrivileges(protocol) {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: {
        standard: true,
        secure: true,
        stream: true,
        supportFetchAPI: true,
        corsEnabled: true,
        bypassCSP: false,
      },
    },
  ]);
}

module.exports = { SceneStore, registerScenePrivileges, SCHEME, SCENE_SCHEME: SCHEME, mimeFor };
