'use strict';
/**
 * HTTP client for the cloud control plane and GitHub.
 * Plain node https (no deps) with redirect handling, timeouts, gzip/deflate/br,
 * a disk cache for the dashboard, and conditional requests (ETag / Last-Modified).
 *
 * Proxy: set `proxy` to http://host:port (or https://, or with credentials
 * http://user:pass@host:port). https targets are tunnelled with CONNECT, plain
 * http targets are sent as absolute-URI requests, which is what most local
 * proxies (Clash / v2ray / Fiddler) expect.
 */
const https = require('https');
const http = require('http');
const net = require('net');
const tls = require('tls');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { ensureDir } = require('./paths');

const USER_AGENT = 'VIAllInOneLauncher/0.1 (+https://vi.ramirinko.top)';

/** Parse "http://user:pass@127.0.0.1:7890" into parts, or null when unusable. */
function parseProxy(proxy) {
  const text = String(proxy || '').trim();
  if (!text) return null;
  try {
    const url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `http://${text}`);
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    if (!url.hostname || !port) return null;
    return {
      protocol: url.protocol,
      host: url.hostname,
      port,
      auth:
        url.username || url.password
          ? `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}`
          : '',
    };
  } catch {
    return null;
  }
}

/** Open a TCP tunnel through the proxy (CONNECT) and hand back a TLS socket. */
function tunnelThroughProxy(target, proxyInfo, timeoutMs) {
  return new Promise((resolve, reject) => {
    const port = Number(target.port || 443);
    const headers = { host: `${target.hostname}:${port}` };
    if (proxyInfo.auth) headers['proxy-authorization'] = proxyInfo.auth;
    const req = http.request({
      host: proxyInfo.host,
      port: proxyInfo.port,
      method: 'CONNECT',
      path: `${target.hostname}:${port}`,
      headers,
      timeout: timeoutMs || 20000,
    });
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`代理 CONNECT 失败 HTTP ${res.statusCode}`));
        return;
      }
      const secure = tls.connect({ socket, servername: target.hostname }, () => resolve(secure));
      secure.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('代理连接超时')));
    req.on('error', reject);
    req.end();
  });
}

/**
 * Try each candidate route until one produces a response the caller can use.
 * Network errors and a rate-limited 403/429/5xx are reasons to try the next
 * route; a normal 4xx is the server's answer and is returned as-is.
 */
async function requestViaRoutes(urlString, options, attemptFn, kind) {
  const routes = proxyCandidates(options.proxy);
  let lastError = null;
  for (let i = 0; i < routes.length; i += 1) {
    const route = routes[i];
    const last = i === routes.length - 1;
    try {
      const res = await attemptFn(urlString, { ...options, proxy: route });
      const status = kind === 'download' ? (res && res.statusCode) || 0 : (res && res.status) || 0;
      const retryable = status >= 500 || status === 403 || status === 429;
      if (!retryable || last) return res;
      if (kind === 'download' && res.resume) res.resume();
      lastError = new Error(`HTTP ${status}`);
    } catch (err) {
      lastError = err;
      if (!isRetryableNetworkError(err) || last) throw err;
    }
  }
  throw lastError || new Error('请求失败');
}

function request(urlString, options = {}, redirects = 0) {
  // options.proxy === undefined means "pick a route": try direct first, then the
  // system proxy. A concrete string (including '') pins the route.
  if ((options.proxy === undefined || options.proxy === null) && redirects === 0) {
    return requestViaRoutes(urlString, options, request, 'request');
  }
  return requestOnce(urlString, options, redirects);
}

function requestOnce(urlString, options = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(urlString);
    } catch (err) {
      reject(new Error(`无效的 URL: ${urlString}`));
      return;
    }
    if (!/^https?:$/.test(url.protocol)) {
      reject(new Error(`不支持的协议: ${url.protocol}`));
      return;
    }
    const isHttps = url.protocol === 'https:';
    const mod = isHttps ? https : http;
    const headers = {
      'user-agent': USER_AGENT,
      accept: options.accept || 'application/json, text/plain, */*',
      'accept-encoding': 'gzip, deflate, br',
      ...(options.headers || {}),
    };
    const proxyInfo = parseProxy(options.proxy);

    const handleResponse = (res) => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirects < 6) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        request(next, options, redirects + 1).then(resolve, reject);
        return;
      }
      const chunks = [];
      let stream = res;
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      stream.on('data', (c) => chunks.push(c));
      stream.on('error', reject);
      stream.on('end', () => {
        const buffer = Buffer.concat(chunks);
        resolve({ status, headers: res.headers, buffer, url: url.toString() });
      });
    };

    if (proxyInfo && isHttps) {
      tunnelThroughProxy(url, proxyInfo, options.timeoutMs).then((socket) => {
        const req = https.request(
          {
            hostname: url.hostname,
            port: url.port || 443,
            path: `${url.pathname}${url.search}`,
            method: options.method || 'GET',
            headers,
            timeout: options.timeoutMs || 20000,
            createConnection: () => socket,
          },
          handleResponse
        );
        req.on('timeout', () => req.destroy(new Error('请求超时')));
        req.on('error', reject);
        if (options.body) req.write(options.body);
        req.end();
      }, reject);
      return;
    }

    const requestOptions = proxyInfo && !isHttps
      ? {
          // absolute-URI form for a plain-HTTP proxy
          protocol: 'http:',
          hostname: proxyInfo.host,
          port: proxyInfo.port,
          path: url.toString(),
          method: options.method || 'GET',
          headers: { ...headers, host: url.host, ...(proxyInfo.auth ? { 'proxy-authorization': proxyInfo.auth } : {}) },
          timeout: options.timeoutMs || 20000,
        }
      : {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || (isHttps ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: options.method || 'GET',
          headers,
          timeout: options.timeoutMs || 20000,
        };

    const req = (proxyInfo && !isHttps ? http : mod).request(requestOptions, handleResponse);
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', (err) => reject(err));
    if (options.body) req.write(options.body);
    req.end();
  });
}

/**
 * Streamed GET: resolves with the raw response so a caller can pipe it to disk.
 * Redirects are followed, `proxy` is honoured the same way as request().
 */
function getStream(urlString, options = {}, redirects = 0) {
  if ((options.proxy === undefined || options.proxy === null) && redirects === 0) {
    return requestViaRoutes(urlString, options, getStream, 'download');
  }
  return getStreamOnce(urlString, options, redirects);
}

function getStreamOnce(urlString, options = {}, redirects = 0) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(urlString);
    } catch {
      reject(new Error(`无效的下载地址: ${urlString}`));
      return;
    }
    if (!/^https?:$/.test(url.protocol)) {
      reject(new Error(`不支持的协议: ${url.protocol}`));
      return;
    }
    const isHttps = url.protocol === 'https:';
    const headers = {
      'user-agent': USER_AGENT,
      'accept-encoding': 'identity',
      ...(options.headers || {}),
    };
    const proxyInfo = parseProxy(options.proxy);
    const timeoutMs = options.timeoutMs || 60000;

    const handle = (res) => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirects < 8) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        getStream(next, options, redirects + 1).then(resolve, reject);
        return;
      }
      resolve(res);
    };

    if (proxyInfo && isHttps) {
      tunnelThroughProxy(url, proxyInfo, timeoutMs).then((socket) => {
        const req = https.request(
          {
            hostname: url.hostname,
            port: url.port || 443,
            path: `${url.pathname}${url.search}`,
            method: 'GET',
            headers,
            timeout: timeoutMs,
            createConnection: () => socket,
          },
          handle
        );
        req.on('timeout', () => req.destroy(new Error('下载超时')));
        req.on('error', reject);
        req.end();
      }, reject);
      return;
    }

    const reqOptions = proxyInfo && !isHttps
      ? {
          protocol: 'http:',
          hostname: proxyInfo.host,
          port: proxyInfo.port,
          path: url.toString(),
          method: 'GET',
          headers: { ...headers, host: url.host, ...(proxyInfo.auth ? { 'proxy-authorization': proxyInfo.auth } : {}) },
          timeout: timeoutMs,
        }
      : {
          protocol: url.protocol,
          hostname: url.hostname,
          port: url.port || (isHttps ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: 'GET',
          headers,
          timeout: timeoutMs,
        };
    const req = (proxyInfo && !isHttps ? http : isHttps ? https : http).request(reqOptions, handle);
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', reject);
    req.end();
  });
}

async function getJson(urlString, options = {}) {
  const res = await request(urlString, { ...options, accept: 'application/json' });
  const text = res.buffer.toString('utf8');
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    const err = new Error(`返回内容不是 JSON（HTTP ${res.status}）`);
    err.status = res.status;
    err.body = text.slice(0, 400);
    throw err;
  }
  return { status: res.status, headers: res.headers, json };
}

/**
 * Dashboard cache. Stores the last good payload plus validators so a refresh
 * can be a cheap 304 and the UI still works offline.
 */
class DashboardCache {
  constructor(dataDir) {
    this.dir = ensureDir(path.join(dataDir, 'cache'));
    this.file = path.join(this.dir, 'dashboard.json');
    this.metaFile = path.join(this.dir, 'dashboard.meta.json');
  }

  read() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return null;
    }
  }

  readMeta() {
    try {
      return JSON.parse(fs.readFileSync(this.metaFile, 'utf8'));
    } catch {
      return {};
    }
  }

  write(payload) {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
    fs.renameSync(tmp, this.file);
  }

  writeMeta(meta) {
    try {
      fs.writeFileSync(this.metaFile, JSON.stringify(meta, null, 2), 'utf8');
    } catch {
      /* ignore */
    }
  }

  async fetch(url, { force = false, ttlMinutes = 360, proxy = '' } = {}) {
    const meta = this.readMeta();
    const ageMs = meta.fetchedAt ? Date.now() - Date.parse(meta.fetchedAt) : Infinity;
    const fresh = Number.isFinite(ageMs) && ageMs < ttlMinutes * 60000;
    if (!force && fresh) {
      const cached = this.read();
      if (cached) return { payload: cached, cached: true, stale: false, fetchedAt: meta.fetchedAt };
    }
    const headers = {};
    if (!force && meta.etag) headers['if-none-match'] = meta.etag;
    if (!force && meta.lastModified) headers['if-modified-since'] = meta.lastModified;
    try {
      const res = await request(url, { headers, timeoutMs: 30000, proxy });
      if (res.status === 304) {
        const cached = this.read();
        if (cached) {
          this.writeMeta({ ...meta, fetchedAt: new Date().toISOString() });
          return { payload: cached, cached: true, stale: false, fetchedAt: new Date().toISOString() };
        }
      }
      if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
      const payload = JSON.parse(res.buffer.toString('utf8'));
      this.write(payload);
      this.writeMeta({
        etag: res.headers.etag || '',
        lastModified: res.headers['last-modified'] || '',
        fetchedAt: new Date().toISOString(),
        url,
      });
      return { payload, cached: false, stale: false, fetchedAt: new Date().toISOString() };
    } catch (err) {
      const cached = this.read();
      if (cached) {
        return {
          payload: cached,
          cached: true,
          stale: true,
          fetchedAt: meta.fetchedAt || '',
          error: err.message,
        };
      }
      throw err;
    }
  }
}

/** GitHub API with a tiny on-disk cache so repeated UI lookups stay cheap. */
class GithubApi {
  constructor(dataDir, { token = '', proxy = '' } = {}) {
    this.dir = ensureDir(path.join(dataDir, 'cache', 'gh'));
    this.token = token;
    this.proxy = proxy;
  }

  cacheFile(key) {
    return path.join(this.dir, `${key.replace(/[^a-zA-Z0-9._-]/g, '_')}.json`);
  }

  async get(pathname, { ttlMinutes = 120, force = false } = {}) {
    const key = pathname.replace(/^\//, '');
    const file = this.cacheFile(key);
    if (!force) {
      try {
        const stat = fs.statSync(file);
        if (Date.now() - stat.mtimeMs < ttlMinutes * 60000) {
          const cached = JSON.parse(fs.readFileSync(file, 'utf8'));
          // Older builds cached the raw GitHub body; newer ones wrap it with the
          // status code so callers keep seeing the same shape on a cache hit.
          if (cached && typeof cached === 'object' && 'status' in cached && 'body' in cached) {
            return { ...cached, cached: true };
          }
          return { status: 200, body: cached, cached: true };
        }
      } catch {
        /* miss */
      }
    }
    const headers = { accept: 'application/vnd.github+json' };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const url = `https://api.github.com/${pathname.replace(/^\//, '')}`;
    // Walk the route list until one answers. A route that throws a network
    // error (or answers 5xx/403 from a rate-limited tunnel) is not the answer
    // when another route might be: the first route to produce a usable body wins.
    const routes = proxyCandidates(this.proxy);
    let res = null;
    let lastError = null;
    for (const route of routes) {
      try {
        const attempt = await request(url, { headers, timeoutMs: 20000, proxy: route });
        res = attempt;
        const retryable = attempt.status >= 500 || attempt.status === 403 || attempt.status === 429;
        if (!retryable || route === routes[routes.length - 1]) break;
      } catch (err) {
        lastError = err;
        if (!isRetryableNetworkError(err) || route === routes[routes.length - 1]) throw err;
      }
    }
    if (!res) throw lastError || new Error('GitHub 请求失败');
    const text = res.buffer.toString('utf8');
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = { message: text.slice(0, 200) };
    }
    const out = { status: res.status, body: json, cached: false };
    if (res.status >= 200 && res.status < 300) {
      try {
        fs.writeFileSync(file, JSON.stringify({ status: res.status, body: json }), 'utf8');
      } catch {
        /* ignore */
      }
    }
    return out;
  }
}

/**
 * The proxy Windows itself is using, or '' when there is none.
 *
 * The launcher used to only honour a proxy typed into its own settings, so a
 * machine with Clash/v2ray configured system-wide looked fine in a browser and
 * timed out in the launcher — GitHub worked on the web page, the app did not.
 * Reading the system setting makes the app follow the browser by default.
 *
 * Only the simple shapes are honoured: a single `host:port`, optionally with a
 * scheme. A PAC script (AutoConfigURL) is not evaluated — it needs a JS engine
 * and the rules are per-URL — so those users still set the proxy by hand.
 */
function systemProxy() {
  if (process.platform !== 'win32') return '';
  try {
    const { execFileSync } = require('child_process');
    const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
    const enabled = execFileSync('reg', ['query', key, '/v', 'ProxyEnable'], {
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true,
    });
    if (!/ProxyEnable\s+REG_DWORD\s+0x1\b/i.test(enabled)) return '';
    const server = execFileSync('reg', ['query', key, '/v', 'ProxyServer'], {
      encoding: 'utf8',
      timeout: 4000,
      windowsHide: true,
    });
    const m = /ProxyServer\s+REG_SZ\s+(\S+)/i.exec(server);
    if (!m) return '';
    const raw = m[1].trim();
    // "http=host:port;https=host:port" is a per-scheme list: prefer the https
    // entry, since that is what GitHub and the dashboard speak.
    if (raw.includes('=')) {
      const parts = raw.split(';').map((p) => p.trim()).filter(Boolean);
      const pick =
        parts.find((p) => /^https=/i.test(p)) || parts.find((p) => /^http=/i.test(p)) || parts[0];
      const value = pick ? pick.slice(pick.indexOf('=') + 1).trim() : '';
      return value ? (/^[a-z]+:\/\//i.test(value) ? value : `http://${value}`) : '';
    }
    return /^[a-z]+:\/\//i.test(raw) ? raw : `http://${raw}`;
  } catch {
    return '';
  }
}

/**
 * The proxy to use for `configured`: an explicit setting wins, otherwise the
 * system one. Kept separate from parseProxy so callers can log which was used.
 */
/**
 * Proxy candidates in the order they should be tried.
 *
 * A configured proxy is used as-is. Otherwise the direct route comes first and
 * the system proxy is the fallback: on a machine with Clash/V2Ray running, going
 * straight through the tunnel is usually right, but some setups only reach
 * GitHub through it — and a proxy that is up but rate-limited returns 403 where
 * a direct request would have worked. Trying direct first, then the tunnel,
 * covers both without the user having to know which one their network needs.
 */
function proxyCandidates(configured) {
  const explicit = String(configured || '').trim();
  if (explicit) return [explicit];
  const sys = systemProxy();
  return sys ? ['', sys] : [''];
}

function resolveProxy(configured) {
  const explicit = String(configured || '').trim();
  if (explicit) return { proxy: explicit, source: 'settings' };
  const sys = systemProxy();
  if (sys) return { proxy: sys, source: 'system' };
  return { proxy: '', source: '' };
}

/** A network failure that is worth retrying down another route. */
function isRetryableNetworkError(err) {
  const code = String(err?.code || '');
  if (['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)) {
    return true;
  }
  const message = String(err?.message || '');
  return /请求超时|下载超时|socket hang up|TLS|certificate|premature close/i.test(message);
}

module.exports = {
  request,
  getStream,
  getJson,
  parseProxy,
  systemProxy,
  resolveProxy,
  proxyCandidates,
  isRetryableNetworkError,
  DashboardCache,
  GithubApi,
  USER_AGENT,
};
