'use strict';
/**
 * Site news feed.
 *
 * The dashboard payload already carries a `timeline` array (the same entries the
 * website renders under 工程档案 → 新闻时间线): community reports, new builds,
 * corrections. We normalise it for the launcher's bottom-left panel.
 */
const KIND_LABEL = {
  milestone: '进展',
  release: '发布',
  correction: '更正',
  news: '动态',
  tool: '工具',
};

function normalizeRepo(repo) {
  const text = String(repo || '').trim();
  return /^[^/\s]+\/[^/\s]+$/.test(text) ? text : '';
}

function cleanTitle(item) {
  const zh = item?.translations?.zh?.title;
  const raw = String(item?.title || zh || '').trim();
  // The site prefixes community submissions with the reporter; keep it readable
  // but drop the doubled whitespace some entries carry.
  return raw.replace(/\s+/g, ' ').slice(0, 220);
}

function normalizeItem(item, index) {
  if (!item) return null;
  const title = cleanTitle(item);
  if (!title) return null;
  const date = String(item.date || '').slice(0, 10);
  const repo = normalizeRepo(item.repo);
  const kind = String(item.kind || 'milestone');
  return {
    id: String(item.id || `${date}-${index}`),
    date,
    time: String(item.date || ''),
    title,
    repo,
    kind,
    kindLabel: KIND_LABEL[kind] || '动态',
    url: String(item.url || (repo ? `https://github.com/${repo}` : 'https://vi.ramirinko.top/')),
    correction: Boolean(item.correction),
  };
}

/**
 * Build the feed out of a dashboard payload.
 * `{ items, days, total, generatedAt }`
 */
function buildFeed(dashboard, { limit = 6, days = 7, now = Date.now() } = {}) {
  const timeline = Array.isArray(dashboard?.timeline) ? dashboard.timeline : [];
  const cutoff = now - Math.max(1, days) * 24 * 60 * 60 * 1000;
  const seen = new Set();
  const items = [];
  for (let i = 0; i < timeline.length; i += 1) {
    const item = normalizeItem(timeline[i], i);
    if (!item) continue;
    const stamp = Date.parse(item.time);
    if (Number.isFinite(stamp) && stamp < cutoff) continue;
    const key = `${item.date}|${item.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  items.sort((a, b) => Date.parse(b.time || 0) - Date.parse(a.time || 0));
  return {
    items: items.slice(0, Math.max(1, limit)),
    days,
    total: items.length,
    generatedAt: dashboard?.generatedAt || '',
  };
}

/** Group a feed into `[{ date, label, items }]` for a date-headed timeline. */
function groupByDate(items, now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const groups = new Map();
  for (const item of items || []) {
    const key = item.date || '未知日期';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const out = [];
  for (const [date, list] of groups) {
    let label = date;
    const stamp = Date.parse(`${date}T00:00:00`);
    if (Number.isFinite(stamp)) {
      const diff = Math.round((today - stamp) / 86400000);
      if (diff === 0) label = '今天';
      else if (diff === 1) label = '昨天';
      else if (diff > 1 && diff < 7) label = `${diff} 天前`;
      else label = date.slice(5);
    }
    out.push({ date, label, items: list });
  }
  return out;
}

module.exports = { buildFeed, groupByDate, normalizeItem, KIND_LABEL };
