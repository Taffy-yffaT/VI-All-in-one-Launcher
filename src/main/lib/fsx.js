'use strict';
/**
 * Archive + download helpers.
 * Uses the bundled tar (bsdtar/libarchive on Windows 10+) which also reads zip,
 * and falls back to PowerShell's Expand-Archive for zip when tar is missing.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { ensureDir } = require('./paths');
const { request, getStream } = require('./net');

const TAR = process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32', 'tar.exe') : 'tar';

function run(cmd, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      windowsHide: true,
      cwd: options.cwd,
      env: { ...process.env, ...(options.env || {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => {
      out += d.toString();
      options.onData?.(d.toString());
    });
    child.stderr.on('data', (d) => {
      err += d.toString();
      options.onData?.(d.toString());
    });
    child.on('error', (e) => resolve({ code: -1, out, err: `${err}${e.message}` }));
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

/**
 * Stream a download to disk with progress, resumable from a partial file.
 * Honours an optional proxy (same syntax as settings.cloud.proxy).
 * Returns { file, bytes }.
 */
async function download(url, destFile, { onProgress, timeoutMs = 0, proxy = '' } = {}) {
  ensureDir(path.dirname(destFile));
  const part = `${destFile}.part`;
  let start = 0;
  try {
    start = fs.statSync(part).size;
  } catch {
    start = 0;
  }
  const headers = {};
  if (start > 0) headers.range = `bytes=${start}-`;

  let res;
  try {
    res = await getStream(url, { headers, timeoutMs: timeoutMs || 120000, proxy });
  } catch (err) {
    throw new Error(`下载失败：${err.message}`);
  }
  const status = res.statusCode || 0;
  if (status !== 200 && status !== 206) {
    res.resume();
    throw new Error(`下载失败 HTTP ${status}`);
  }
  // A proxy or server that ignores Range answers 200 with the whole body.
  const resuming = status === 206 && start > 0;
  const totalHeader = res.headers['content-length'];
  const total = totalHeader ? Number(totalHeader) + (resuming ? start : 0) : 0;
  let received = resuming ? start : 0;

  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    const out = fs.createWriteStream(part, { flags: resuming ? 'a' : 'w' });
    res.on('data', (chunk) => {
      received += chunk.length;
      onProgress?.({ received, total, percent: total ? Math.min(100, (received / total) * 100) : 0 });
    });
    res.pipe(out);
    out.on('finish', () => {
      out.close(() => {
        if (settled) return;
        settled = true;
        try {
          fs.renameSync(part, destFile);
        } catch (err) {
          reject(err);
          return;
        }
        resolve({ file: destFile, bytes: received });
      });
    });
    out.on('error', fail);
    res.on('error', fail);
  });
}

/** Extract an archive into destDir. Returns { ok, command, output }. */
async function extract(archive, destDir, { onData } = {}) {
  ensureDir(destDir);
  const lower = archive.toLowerCase();
  const isZip = lower.endsWith('.zip');
  const isSevenZip = lower.endsWith('.7z');
  if (isSevenZip) {
    return { ok: false, command: '', output: '系统未内置 7z 解压支持，请手动解压或选择 zip/exe 发布包' };
  }
  if (fs.existsSync(TAR)) {
    const res = await run(TAR, ['-xf', archive, '-C', destDir], { onData });
    if (res.code === 0) return { ok: true, command: 'tar', output: res.out + res.err };
    // bsdtar on some builds needs the zip flag spelled out.
    if (isZip) {
      const retry = await run(TAR, ['-xf', archive, '-C', destDir, '--force-local'], { onData });
      if (retry.code === 0) return { ok: true, command: 'tar', output: retry.out + retry.err };
      return { ok: false, command: 'tar', output: `${res.err}\n${retry.err}` };
    }
    return { ok: false, command: 'tar', output: res.err || res.out };
  }
  if (isZip) {
    const ps = await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
      ],
      { onData }
    );
    return { ok: ps.code === 0, command: 'powershell', output: ps.out + ps.err };
  }
  return { ok: false, command: '', output: '没有可用的解压工具' };
}

/** Read the first bytes of a URL to sniff content type without downloading it. */
async function head(url) {
  try {
    const res = await request(url, { method: 'HEAD', timeoutMs: 15000 });
    return { status: res.status, headers: res.headers };
  } catch (err) {
    return { status: 0, headers: {}, error: err.message };
  }
}

function dirSize(dir) {
  let total = 0;
  const walk = (p) => {
    let entries;
    try {
      entries = fs.readdirSync(p, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(p, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) {
        try {
          total += fs.statSync(full).size;
        } catch {
          /* ignore */
        }
      }
    }
  };
  walk(dir);
  return total;
}

/** Remove a directory, tolerating locked files (best effort, retries once). */
async function rmrf(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 120 });
    return true;
  } catch {
    return false;
  }
}

module.exports = { run, download, extract, head, dirSize, rmrf, TAR };
