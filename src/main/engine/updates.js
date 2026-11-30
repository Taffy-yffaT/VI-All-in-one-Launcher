'use strict';
/**
 * Update engine — "检查更新" for deployed ports.
 *
 * Compares the version recorded in settings.installed against the newest GitHub
 * release of the same repository (pickRelease from ../deploy) and reports the
 * repositories that have a newer build. Everything here is pure: no network, no
 * fs, no Electron — the main process fetches releases and decides when to check
 * (see shouldCheck).
 *
 * Version styles seen in the wild:
 *   v2026.11.29.01                  numbers [2026,11,29,1] -> kind 'date'
 *   checkpoint-jogavel-2026-11-25   numbers [2026,11,25], date 2026-11-25
 *   build-768                       numbers [768]          -> kind 'build'
 *   v0.5.8 / 0.1.0                  numbers [0,5,8]        -> kind 'semver'
 *   local / ''                      no numbers             -> kind 'unknown'
 *
 * An unparseable version never becomes an update: compareVersions returns 0
 * ("无法判断") so a local/unknown build is never nagged about.
 */
const { pickRelease, pickAsset } = require('../deploy');

/** A release counts as newer than the deployment only when published > deployed + this. */
const FALLBACK_MIN_DELTA_MS = 60 * 1000;
const DEFAULT_INTERVAL_MINUTES = 60;
const MIN_INTERVAL_MINUTES = 5;
const SUMMARY_LIMIT = 3;
const DATE_MIN_YEAR = 1900;

/** Fresh "unparseable" result (never share mutable arrays). */
function unknownVersion() {
  return { raw: '', nums: [], date: null, kind: 'unknown' };
}

/**
 * Build a UTC date from the first three numeric segments, or null when the
 * segments do not describe a real calendar day (2026.99.99, 2026.2.30, ...).
 */
function parseDateFromNums(nums) {
  if (!Array.isArray(nums) || nums.length < 3) return null;
  const [year, month, day] = nums;
  if (year < DATE_MIN_YEAR || year > 9999) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

/**
 * @param {string} text
 * @returns {{raw: string, nums: number[], date: Date|null, kind: 'semver'|'date'|'build'|'unknown'}}
 */
function parseVersion(text) {
  if (typeof text !== 'string') return unknownVersion();
  const raw = text;
  const nums = (raw.match(/[0-9]+/g) || []).map((part) => Number(part));
  let kind = 'unknown';
  if (nums.length >= 4 && nums[0] >= DATE_MIN_YEAR) {
    kind = 'date';
  } else if (/build/i.test(raw)) {
    kind = 'build';
  } else if (nums.length >= 1 && nums.length <= 3 && nums.every((n) => n < DATE_MIN_YEAR)) {
    kind = 'semver';
  }
  return { raw, nums, date: parseDateFromNums(nums), kind };
}

/** Numeric comparison with zero padding, so [1] and [1,0,0] are equal. */
function compareNums(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const x = i < a.length ? a[i] : 0;
    const y = i < b.length ? b[i] : 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/**
 * Compare two version strings. Returns -1 | 0 | 1.
 * 0 means "equal or impossible to tell" (empty/local/unknown), never an error.
 *
 * @param {string} a
 * @param {string} b
 */
function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left.nums.length || !right.nums.length) return 0;

  // A date-style tag beats a plain semantic version, unless the "semver" is
  // really a date in disguise (first number looks like a year).
  if (left.kind === 'date' && right.kind === 'semver' && right.nums[0] < DATE_MIN_YEAR) return 1;
  if (right.kind === 'date' && left.kind === 'semver' && left.nums[0] < DATE_MIN_YEAR) return -1;

  return compareNums(left.nums, right.nums);
}

/** Repo-relative entry version as a trimmed string ('' when absent). */
function versionOf(entry) {
  const value = entry && entry.version;
  if (value === undefined || value === null) return '';
  return String(value);
}

/** True for "we have no comparable version yet" markers. */
function isUnversioned(version) {
  const text = String(version || '').trim();
  return !text || text.toLowerCase() === 'local';
}

/**
 * Decide whether one deployed port has an update.
 *
 * @param {{version?: string, deployedAt?: string, source?: string}} entry
 * @param {Array<object>|null} releases raw GitHub releases for that repo
 * @returns {{hasUpdate: boolean, current: string, latest: string, reason: string, release: object|null}}
 */
function diffRelease(entry, releases) {
  const record = entry || {};
  const current = versionOf(record);
  const release = pickRelease(releases);

  if (!release) {
    return {
      hasUpdate: false,
      current,
      latest: '',
      reason: '没有可用的发布版本',
      release: null,
    };
  }

  const latest = release.tag === undefined || release.tag === null ? '' : String(release.tag);

  // First time we record this repo (or a local build): never auto-overwrite it.
  if (isUnversioned(current)) {
    return { hasUpdate: false, current, latest, reason: '首次记录版本', release };
  }

  const cmp = compareVersions(latest, current);
  if (cmp > 0) {
    return { hasUpdate: true, current, latest, reason: '有新版本', release };
  }
  if (cmp < 0) {
    return { hasUpdate: false, current, latest, reason: '本地版本更新', release };
  }

  // Numbers are equal but the tags differ (v1.2.3 vs 1.2.3, or a re-published
  // build). Fall back to timestamps, but only with a real 60s margin.
  if (latest !== current) {
    const published = Date.parse(release.publishedAt);
    const deployed = Date.parse(record.deployedAt);
    if (
      Number.isFinite(published) &&
      Number.isFinite(deployed) &&
      published - deployed > FALLBACK_MIN_DELTA_MS
    ) {
      return {
        hasUpdate: true,
        current,
        latest,
        reason: '发布页有更新的构建',
        release,
      };
    }
  }

  return { hasUpdate: false, current, latest, reason: '已是最新', release };
}

/** Bytes to download for a release: the best artifact, else the sum of assets. */
function releaseSize(release) {
  const assets = Array.isArray(release && release.assets) ? release.assets : [];
  if (!assets.length) return 0;
  const picked = pickAsset(assets, null);
  const pickedSize = Number(picked && picked.size);
  if (Number.isFinite(pickedSize) && pickedSize > 0) return pickedSize;
  return assets.reduce((sum, asset) => sum + (Number(asset && asset.size) || 0), 0);
}

/** Timestamp for sorting; missing/unparseable dates sort last. */
function timeOf(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : -Infinity;
}

/**
 * Build the update plan for every deployed port.
 *
 * @param {{installed?: object, releasesByRepo?: object}} input
 * @returns {{updates: Array<object>, checked: number, skipped: number}}
 */
function planUpdates(input) {
  const opts = input && typeof input === 'object' ? input : {};
  const installed = opts.installed && typeof opts.installed === 'object' ? opts.installed : {};
  const releasesByRepo =
    opts.releasesByRepo && typeof opts.releasesByRepo === 'object' ? opts.releasesByRepo : {};

  const updates = [];
  let checked = 0;
  let skipped = 0;

  for (const repo of Object.keys(installed)) {
    const entry = installed[repo] || {};
    // 'adopt' = a build the user brought in locally; never part of cloud updates.
    if (entry.source === 'adopt') continue;
    checked += 1;

    const diff = diffRelease(entry, releasesByRepo[repo]);
    if (!diff.release) {
      skipped += 1;
      continue;
    }
    if (!diff.hasUpdate) continue;

    const release = diff.release;
    updates.push({
      repo: entry.repo || repo,
      current: diff.current,
      latest: diff.latest,
      reason: diff.reason,
      tag: release.tag,
      publishedAt: release.publishedAt || '',
      sizeBytes: releaseSize(release),
      assets: Array.isArray(release.assets) ? release.assets : [],
    });
  }

  updates.sort((a, b) => timeOf(b.publishedAt) - timeOf(a.publishedAt));
  return { updates, checked, skipped };
}

/**
 * Should the auto check run now? Interval is clamped to >= 5 minutes, defaults
 * to 60 when missing/invalid. The caller must persist lastCheckAt after a check
 * so this gate actually throttles.
 *
 * @param {object} settings
 * @param {number} [now]
 * @returns {boolean}
 */
function shouldCheck(settings, now) {
  const store = settings && typeof settings === 'object' ? settings : {};
  const updates = store.updates && typeof store.updates === 'object' ? store.updates : {};

  if (updates.autoCheck === false) return false;

  const rawLast = updates.lastCheckAt;
  const lastCheckAt = rawLast === undefined || rawLast === null ? '' : rawLast;
  if (typeof lastCheckAt === 'string' && !lastCheckAt.trim()) return true;
  if (typeof lastCheckAt === 'number') {
    if (!Number.isFinite(lastCheckAt)) return true;
  }

  const last =
    typeof lastCheckAt === 'number' ? lastCheckAt : Date.parse(String(lastCheckAt));
  if (!Number.isFinite(last)) return true; // '' / garbage => check

  let interval = Number(updates.intervalMinutes);
  if (!Number.isFinite(interval) || interval <= 0) interval = DEFAULT_INTERVAL_MINUTES;
  interval = Math.max(MIN_INTERVAL_MINUTES, interval);

  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  return nowMs - last >= interval * 60000;
}

/**
 * One-line Chinese summary for the UI, e.g.
 * "2 个仓库有新版本：owner/a v2026.11.29.01、owner/b v2026.11.30.01"
 *
 * @param {Array<object>} updates
 * @returns {string}
 */
function formatUpdateSummary(updates) {
  const list = (Array.isArray(updates) ? updates : []).filter(Boolean);
  if (!list.length) return '所有仓库都是最新版本';

  const shown = list.slice(0, SUMMARY_LIMIT).map((item) => {
    const repo = String((item && item.repo) || '');
    const latest =
      item && item.latest !== undefined && item.latest !== null ? String(item.latest) : '';
    return latest ? `${repo} ${latest}` : repo;
  });
  const tail = list.length > SUMMARY_LIMIT ? ' 等' : '';
  return `${list.length} 个仓库有新版本：${shown.join('、')}${tail}`;
}

module.exports = {
  parseVersion,
  compareVersions,
  diffRelease,
  planUpdates,
  shouldCheck,
  formatUpdateSummary,
};
