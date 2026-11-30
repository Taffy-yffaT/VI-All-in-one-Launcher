'use strict';
/**
 * Catalog: joins the site dashboard (cloud control) with the adapter registry so
 * the UI can show every runner project and whether it can be deployed.
 */
const { GithubApi } = require('./lib/net');

const TYPE_LABEL = { runner: '运行与适配', tool: '工具', resource: '资源', adjacent: '周边' };
const STATUS_LABEL = { progress: '开发中', early: '早期', tool: '工具', reference: '参考资料' };

function normalizeRepoKey(repo) {
  return String(repo || '').trim().toLowerCase();
}

class Catalog {
  constructor({ registry, dataDir, log, icons = null }) {
    this.registry = registry;
    this.log = log;
    this.github = new GithubApi(dataDir);
    this.icons = icons;
    this.dashboard = null;
    this.adapters = registry.list();
    this.index = new Map(this.adapters.map((a) => [normalizeRepoKey(a.repo), a]));
  }

  /** Point the catalogue at the icon cache (may be swapped after construction). */
  setIcons(icons) {
    this.icons = icons;
  }

  /** Keep the GitHub client in sync with settings.cloud (token / proxy). */
  setCloud({ token = '', proxy = null } = {}) {
    this.github.token = token;
    this.github.proxy = proxy;
  }

  setDashboard(payload) {
    this.dashboard = payload || null;
  }

  /** All runner projects known to the site, annotated with adapter info. */
  projects() {
    const out = [];
    const seen = new Set();
    for (const p of this.dashboard?.projects || []) {
      if (p.type !== 'runner') continue;
      const key = normalizeRepoKey(p.repo);
      const adapter = this.index.get(key) || null;
      seen.add(key);
      out.push(this.decorate(p, adapter));
    }
    // Adapters the site does not (or no longer) list still show up.
    for (const adapter of this.adapters) {
      const key = normalizeRepoKey(adapter.repo);
      if (seen.has(key)) continue;
      out.push(
        this.decorate(
          {
            repo: adapter.repo,
            title: adapter.title || adapter.repo,
            status: 'progress',
            summary: adapter.summary || '',
            tags: adapter.tags || [],
            game: adapter.game || '',
            progress: adapter.progress || '',
            url: `https://github.com/${adapter.repo}`,
            github: {},
          },
          adapter
        )
      );
    }
    const rank = { progress: 0, early: 1, reference: 2 };
    out.sort((a, b) => {
      if (a.deployable !== b.deployable) return a.deployable ? -1 : 1;
      const ra = rank[a.status] ?? 3;
      const rb = rank[b.status] ?? 3;
      if (ra !== rb) return ra - rb;
      return (b.github?.stars || 0) - (a.github?.stars || 0);
    });
    return out;
  }

  decorate(project, adapter) {
    return {
      repo: project.repo,
      title: project.title || project.repo,
      status: project.status || 'early',
      statusLabel: project.statusLabel || STATUS_LABEL[project.status] || project.status,
      statusColor: project.statusColor || '',
      typeLabel: project.typeLabel || TYPE_LABEL[project.type] || '',
      summary: project.summary || '',
      approach: project.approach || '',
      state: project.state || '',
      progress: project.progress || adapter?.progress || '',
      game: project.game || '',
      tags: project.tags || [],
      url: project.url || `https://github.com/${project.repo}`,
      logo: project.logo || '',
      icon: this.icons ? this.icons.readDataUrl(project.repo) : '',
      github: project.github || {},
      daysSincePush: project.daysSincePush,
      deployable: Boolean(adapter?.deployable),
      skipReason: adapter ? adapter.skipReason : '站内档案没有对应的可部署仓库',
      adapterId: adapter?.id || '',
      family: adapter?.family || '',
      familyLabel: adapter?.familyLabel || '',
      release: adapter?.release || null,
      launch: adapter?.launch || null,
      preload: adapter?.preload || null,
      params: adapter?.params || [],
      deploy: adapter?.deploy || null,
      env: adapter?.env || {},
    };
  }

  get(repo) {
    return this.projects().find((p) => normalizeRepoKey(p.repo) === normalizeRepoKey(repo)) || null;
  }

  /** Query GitHub for the newest release of a repo (cached on disk). */
  async release(repo, { force = false } = {}) {
    const res = await this.github.get(`repos/${repo}/releases?per_page=5`, { force, ttlMinutes: 30 });
    if (res.status === 404) return { ok: false, reason: '仓库不存在或已下架', releases: [] };
    if (res.status === 403) return { ok: false, reason: 'GitHub API 速率限制，请稍后再试', releases: [] };
    if (res.status !== 200 || !Array.isArray(res.body)) {
      return { ok: false, reason: `GitHub 返回 ${res.status}`, releases: [] };
    }
    const releases = res.body.map((r) => ({
      tag: r.tag_name,
      name: r.name,
      publishedAt: r.published_at,
      prerelease: r.prerelease,
      draft: r.draft,
      htmlUrl: r.html_url,
      body: (r.body || '').slice(0, 4000),
      assets: (r.assets || []).map((a) => ({
        name: a.name,
        size: a.size,
        url: a.browser_download_url,
        contentType: a.content_type,
        downloadCount: a.download_count,
      })),
    }));
    return { ok: true, releases, cached: res.cached };
  }
}

module.exports = { Catalog, normalizeRepoKey };
