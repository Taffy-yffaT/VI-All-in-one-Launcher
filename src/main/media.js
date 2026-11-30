'use strict';
/**
 * Local media bridge.
 *
 * The renderer runs with `connect-src 'none'` and cannot load `file://` URLs, but
 * Wallpaper Engine wallpapers are ordinary files on disk (preview.jpg, scene.pkg,
 * 100–250 MB .mp4 loops). Copying a 200 MB video into a data: URL is not an
 * option, so we register a private `we-media://` scheme that streams a file the
 * main process has explicitly allow-listed.
 *
 * URLs are opaque tokens: `we-media://local/<sha1>.<ext>`. The renderer never
 * learns a path it could use to read something we did not hand out.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');

const SCHEME = 'we-media';
const HOST = 'local';
const MIME = new Map([
  ['.mp4', 'video/mp4'],
  ['.m4v', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.mov', 'video/quicktime'],
  ['.mkv', 'video/x-matroska'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.png', 'image/png'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.bmp', 'image/bmp'],
]);

function mimeFor(file) {
  return MIME.get(path.extname(String(file || '')).toLowerCase()) || 'application/octet-stream';
}

class MediaStore {
  constructor({ log } = {}) {
    this.log = log || (() => {});
    this.tokens = new Map(); // token -> absolute path
    this.paths = new Map(); // absolute path -> token
  }

  /** Opaque URL for a file, or '' when the file is missing / not media. */
  urlFor(file) {
    const abs = path.resolve(String(file || ''));
    if (!abs || !fs.existsSync(abs)) return '';
    const ext = path.extname(abs).toLowerCase();
    if (!MIME.has(ext)) return '';
    let token = this.paths.get(abs);
    if (!token) {
      token = crypto.createHash('sha1').update(abs).digest('hex').slice(0, 24) + ext;
      this.paths.set(abs, token);
      this.tokens.set(token, abs);
    }
    return `${SCHEME}://${HOST}/${token}`;
  }

  /** Resolve a request URL back to a file, refusing anything unknown. */
  resolve(requestUrl) {
    let url;
    try {
      url = new URL(requestUrl);
    } catch {
      return '';
    }
    if (url.protocol !== `${SCHEME}:`) return '';
    const token = path.basename(url.pathname);
    const file = this.tokens.get(token);
    if (!file || !fs.existsSync(file)) return '';
    return file;
  }

  /** `protocol.handle` callback: streams the file, honouring Range requests. */
  async handle(request) {
    const file = this.resolve(request.url);
    if (!file) return new Response('not found', { status: 404 });
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return new Response('not found', { status: 404 });
    }
    const mime = mimeFor(file);
    const total = stat.size;
    const range = request.headers.get('range');
    const base = {
      'Content-Type': mime,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
    };

    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      if (match) {
        let start = match[1] ? Number(match[1]) : 0;
        let end = match[2] ? Number(match[2]) : total - 1;
        if (!match[1] && match[2]) {
          // Suffix range: last N bytes.
          start = Math.max(0, total - Number(match[2]));
          end = total - 1;
        }
        start = Math.min(start, Math.max(0, total - 1));
        end = Math.min(end, total - 1);
        if (end < start) {
          return new Response('range not satisfiable', {
            status: 416,
            headers: { 'Content-Range': `bytes */${total}` },
          });
        }
        const stream = Readable.toWeb(fs.createReadStream(file, { start, end }));
        return new Response(stream, {
          status: 206,
          headers: {
            ...base,
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Content-Length': String(end - start + 1),
          },
        });
      }
    }

    const stream = Readable.toWeb(fs.createReadStream(file));
    return new Response(stream, {
      status: 200,
      headers: { ...base, 'Content-Length': String(total) },
    });
  }

  clear() {
    this.tokens.clear();
    this.paths.clear();
  }
}

/** Must run before `app.whenReady()`. */
function registerPrivileges(protocol) {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: false },
    },
  ]);
}

module.exports = { MediaStore, registerPrivileges, SCHEME, mimeFor };
