'use strict';
/**
 * Adapter catalogue.
 *
 * Two layers:
 *  1. the built-in catalogue shipped in resources/adapters.json (offline truth),
 *  2. an optional remote override (cloud control) merged over it at runtime.
 *
 * A project that has no downloadable artifact is kept as `deployable:false`
 * with a reason, so the UI can list it and grey it out ("没有仓库的跳过").
 */
const fs = require('fs');
const path = require('path');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function normalizeEntry(entry) {
  const repo = String(entry.repo || '').trim();
  const family = entry.family || 'other';
  const deploy = entry.deploy || {};
  const launch = entry.launch || null;
  const preload = entry.preload || null;
  return {
    ...entry,
    repo,
    id: entry.id || repo.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase(),
    family,
    deployable: Boolean(entry.deployable),
    skipReason: entry.skipReason || (entry.deployable ? '' : '该工程未发布可直接部署的构建产物'),
    release: entry.release || null,
    deploy: {
      strategy: deploy.strategy || 'zip-extract',
      targetSubdir: deploy.targetSubdir || `ports/${repo.replace(/[^a-zA-Z0-9]+/g, '_')}`,
      notes: deploy.notes || '',
      stripRootDir: deploy.stripRootDir !== false,
      requiredFiles: deploy.requiredFiles || [],
    },
    launch,
    preload,
    params: Array.isArray(entry.params) ? entry.params : [],
    env: entry.env || {},
    tags: entry.tags || [],
    familyLabel: entry.familyLabel || family,
  };
}

class AdapterRegistry {
  constructor({ bundledFile, dataDir, log = () => {} }) {
    this.bundledFile = bundledFile;
    this.dataDir = dataDir;
    this.log = log;
    this.remoteFile = path.join(dataDir, 'cache', 'adapters.remote.json');
    this.bundled = readJson(bundledFile) || { adapters: [], generatedAt: '', sources: {} };
    this.remote = readJson(this.remoteFile);
    this.source = 'bundled';
  }

  /** Merge remote over bundled by repo key. */
  list() {
    const byRepo = new Map();
    for (const raw of this.bundled.adapters || []) {
      const entry = normalizeEntry(raw);
      if (entry.repo) byRepo.set(entry.repo.toLowerCase(), entry);
    }
    let remoteUsed = 0;
    for (const raw of this.remote?.adapters || []) {
      const entry = normalizeEntry(raw);
      if (!entry.repo) continue;
      byRepo.set(entry.repo.toLowerCase(), { ...(byRepo.get(entry.repo.toLowerCase()) || {}), ...entry });
      remoteUsed += 1;
    }
    if (remoteUsed) this.source = 'bundled+remote';
    return Array.from(byRepo.values());
  }

  get(repo) {
    const key = String(repo || '').toLowerCase();
    return this.list().find((a) => a.repo.toLowerCase() === key) || null;
  }

  meta() {
    return {
      bundledGeneratedAt: this.bundled.generatedAt || '',
      bundledCount: (this.bundled.adapters || []).length,
      remoteGeneratedAt: this.remote?.generatedAt || '',
      remoteCount: (this.remote?.adapters || []).length,
      source: this.source,
    };
  }

  /** Install/refresh a remote adapter document. */
  async installRemote(url, fetchJson) {
    const payload = await fetchJson(url);
    if (!payload || !Array.isArray(payload.adapters)) {
      throw new Error('远程适配清单格式不正确：缺少 adapters 数组');
    }
    fs.mkdirSync(path.dirname(this.remoteFile), { recursive: true });
    fs.writeFileSync(this.remoteFile, JSON.stringify(payload, null, 2), 'utf8');
    this.remote = payload;
    this.log(`已加载远程适配清单：${payload.adapters.length} 个仓库`);
    return this.meta();
  }

  clearRemote() {
    try {
      fs.unlinkSync(this.remoteFile);
    } catch {
      /* ignore */
    }
    this.remote = null;
    this.source = 'bundled';
  }
}

module.exports = { AdapterRegistry, normalizeEntry };
