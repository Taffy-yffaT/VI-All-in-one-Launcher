'use strict';
/**
 * Assertion tests for src/main/engine/updates.js — no Electron, no network.
 *
 *   node tools/test-updates.js
 *
 * Prints "全部通过" and exits 0 when every assertion holds.
 */
const assert = require('assert');

const {
  parseVersion,
  compareVersions,
  diffRelease,
  planUpdates,
  shouldCheck,
  formatUpdateSummary,
} = require('../src/main/engine/updates');

let passed = 0;

/** strict equal + count */
function eq(actual, expected, msg) {
  assert.strictEqual(actual, expected, msg);
  passed += 1;
}
/** deep equal + count */
function deep(actual, expected, msg) {
  assert.deepStrictEqual(actual, expected, msg);
  passed += 1;
}
/** truthy + count */
function ok(actual, msg) {
  assert.ok(actual, msg);
  passed += 1;
}

/** Minimal release factory matching the shape pickRelease expects. */
function release(tag, publishedAt, extra) {
  return {
    tag,
    name: tag,
    publishedAt,
    prerelease: false,
    draft: false,
    htmlUrl: `https://example.invalid/${tag}`,
    body: '',
    assets: [{ name: 'build-win64.zip', size: 12345, url: `https://example.invalid/${tag}.zip`, contentType: 'application/zip' }],
    ...(extra || {}),
  };
}

function main() {
  // ---------------------------------------------------------------- parseVersion
  const dated = parseVersion('v2026.11.29.01');
  deep(dated.nums, [2026, 11, 29, 1], 'parseVersion: v2026.11.29.01 -> 4 段数字（前导 0 去掉）');
  eq(dated.kind, 'date', 'parseVersion: 4 段且首段 >= 1900 判定为 date');
  eq(dated.raw, 'v2026.11.29.01', 'parseVersion: raw 保留原始字符串');
  eq(dated.date.toISOString().slice(0, 10), '2026-11-29', 'parseVersion: date 取前 3 段');

  const build = parseVersion('build-768');
  deep(build.nums, [768], 'parseVersion: build-768 -> [768]');
  eq(build.kind, 'build', 'parseVersion: build 前缀判定为 build');
  eq(build.date, null, 'parseVersion: build 只有 1 段，没有日期');

  const semver = parseVersion('v0.5.8');
  deep(semver.nums, [0, 5, 8], 'parseVersion: v0.5.8 -> [0,5,8]');
  eq(semver.kind, 'semver', 'parseVersion: 3 段且都 < 1900 判定为 semver');

  const checkpoint = parseVersion('checkpoint-jogavel-2026-11-25');
  deep(checkpoint.nums, [2026, 11, 25], 'parseVersion: checkpoint tag 提取 3 段数字');
  eq(checkpoint.date.toISOString().slice(0, 10), '2026-11-25', 'parseVersion: checkpoint tag 带日期');
  eq(checkpoint.kind, 'unknown', 'parseVersion: 3 段但首段 >= 1900 不属于 semver -> unknown');

  deep(parseVersion('local').nums, [], 'parseVersion: local 没有数字');
  eq(parseVersion('local').kind, 'unknown', 'parseVersion: local 为 unknown');
  eq(parseVersion('').raw, '', 'parseVersion: 空字符串 raw 为空');
  eq(parseVersion('').kind, 'unknown', 'parseVersion: 空字符串为 unknown');
  eq(parseVersion(null).raw, '', 'parseVersion: null 容错');
  eq(parseVersion(undefined).kind, 'unknown', 'parseVersion: undefined 容错');
  deep(parseVersion(12345).nums, [], 'parseVersion: 非字符串容错（不抛异常）');
  eq(parseVersion('v2026.02.30.01').date, null, 'parseVersion: 不存在的日期返回 null');

  // ------------------------------------------------------------ compareVersions
  eq(compareVersions('v2026.11.29.01', 'v2026.11.28.01'), 1, 'compareVersions: 日期更新');
  eq(compareVersions('v2026.11.29.01', 'v2026.11.29.01'), 0, 'compareVersions: 完全相同');
  eq(compareVersions('v2026.11.29.01', 'v2026.11.30.01'), -1, 'compareVersions: 日期更旧');
  eq(compareVersions('v2026.11.29.01', 'v2026.11.29'), 1, 'compareVersions: 缺位补 0（.01 > 缺位）');
  eq(compareVersions('v1.0.0', 'v1.0'), 0, 'compareVersions: 补零后相等');
  eq(compareVersions('v1.0', 'v1.0.0'), 0, 'compareVersions: 补零相等（反向）');
  eq(compareVersions('v2026.11.29.01', 'v0.5.8'), 1, 'compareVersions: date 风格比 semver 新');
  eq(compareVersions('v0.5.8', 'v2026.11.29.01'), -1, 'compareVersions: semver 比 date 风格旧');
  eq(compareVersions('build-768', 'build-900'), -1, 'compareVersions: build 编号比较');
  eq(compareVersions('v2026.11.29.01', 'build-900'), 1, 'compareVersions: date 与 build 逐位比较');
  eq(compareVersions('local', 'v2026.11.29.01'), 0, 'compareVersions: local 无法判断 -> 0');
  eq(compareVersions('', 'v2026.11.29.01'), 0, 'compareVersions: 空版本 -> 0');
  eq(compareVersions(null, undefined), 0, 'compareVersions: null/undefined -> 0（不抛异常）');
  eq(compareVersions('v1.2.3', '1.2.3'), 0, 'compareVersions: 只差前缀 v -> 0');

  // ---------------------------------------------------------------- diffRelease
  const noReleases = diffRelease({ version: 'v1.0.0' }, []);
  eq(noReleases.hasUpdate, false, 'diffRelease: 没有发布版本 -> 不更新');
  eq(noReleases.reason, '没有可用的发布版本', 'diffRelease: 没有发布版本的原因');
  eq(noReleases.release, null, 'diffRelease: 没有发布版本 release 为 null');

  const onlyDraft = diffRelease({ version: 'v1.0.0' }, [release('v9.9.9', '2026-11-29T00:00:00Z', { draft: true })]);
  eq(onlyDraft.release, null, 'diffRelease: 只有 draft 视为没有发布版本');

  const firstTime = diffRelease({ version: '' }, [release('v2026.11.29.01', '2026-11-29T00:00:00Z')]);
  eq(firstTime.hasUpdate, false, 'diffRelease: 空版本首次记录不更新');
  eq(firstTime.reason, '首次记录版本', 'diffRelease: 空版本原因');
  eq(firstTime.latest, 'v2026.11.29.01', 'diffRelease: 首次记录仍返回 latest');
  eq(firstTime.release.tag, 'v2026.11.29.01', 'diffRelease: 首次记录返回 release 对象');

  const localBuild = diffRelease({ version: 'local' }, [release('v2026.11.29.01', '2026-11-29T00:00:00Z')]);
  eq(localBuild.hasUpdate, false, 'diffRelease: local 版本不参与云端更新');
  eq(localBuild.reason, '首次记录版本', 'diffRelease: local 视为首次记录');

  const newer = diffRelease(
    { version: 'v2026.11.28.01', deployedAt: '2026-11-28T00:00:00Z' },
    [release('v2026.11.29.01', '2026-11-29T00:00:00Z')]
  );
  eq(newer.hasUpdate, true, 'diffRelease: 远端更新 -> hasUpdate');
  eq(newer.reason, '有新版本', 'diffRelease: 远端更新的原因');
  eq(newer.current, 'v2026.11.28.01', 'diffRelease: current 原样返回');
  eq(newer.latest, 'v2026.11.29.01', 'diffRelease: latest 为 release tag');

  const older = diffRelease({ version: 'v2026.11.30.01' }, [release('v2026.11.29.01', '2026-11-29T00:00:00Z')]);
  eq(older.hasUpdate, false, 'diffRelease: 本地更新 -> 不更新');
  eq(older.reason, '本地版本更新', 'diffRelease: 本地更新的原因');

  const same = diffRelease({ version: 'v2026.11.29.01' }, [release('v2026.11.29.01', '2026-11-29T00:00:00Z')]);
  eq(same.hasUpdate, false, 'diffRelease: 版本相同 -> 不更新');
  eq(same.reason, '已是最新', 'diffRelease: 版本相同的原因');

  // same numbers, different tag + publishedAt fallback
  const fallback = diffRelease(
    { version: 'v2026.11.29', deployedAt: '2026-11-28T00:00:00Z' },
    [release('v2026.11.29.0', '2026-11-29T00:00:00Z')]
  );
  eq(fallback.hasUpdate, true, 'diffRelease: 数字相同但 tag 不同且发布更晚 -> 兜底更新');
  eq(fallback.reason, '发布页有更新的构建', 'diffRelease: 兜底原因');

  const tooClose = diffRelease(
    { version: 'v2026.11.29', deployedAt: '2026-11-28T23:59:30Z' },
    [release('v2026.11.29.0', '2026-11-29T00:00:00Z')]
  );
  eq(tooClose.hasUpdate, false, 'diffRelease: 发布仅早于部署 30 秒 -> 不算更新');

  const noDeployedAt = diffRelease({ version: 'v2026.11.29' }, [release('v2026.11.29.0', '2026-11-29T00:00:00Z')]);
  eq(noDeployedAt.hasUpdate, false, 'diffRelease: deployedAt 缺失不抛异常且不更新');
  eq(noDeployedAt.reason, '已是最新', 'diffRelease: deployedAt 缺失按已是最新处理');

  const badDeployedAt = diffRelease(
    { version: 'v2026.11.29', deployedAt: 'not-a-date' },
    [release('v2026.11.29.0', '2026-11-29T00:00:00Z')]
  );
  eq(badDeployedAt.hasUpdate, false, 'diffRelease: deployedAt 非法日期不抛异常');

  // prerelease preference: pickRelease keeps the stable one even if the
  // prerelease is newer, so a stable tag older than the deployed one wins.
  const preferStable = diffRelease(
    { version: 'v2026.11.29.01' },
    [
      release('v2026.11.30.01', '2026-11-30T00:00:00Z', { prerelease: true }),
      release('v2026.11.28.01', '2026-11-28T00:00:00Z'),
    ]
  );
  eq(preferStable.latest, 'v2026.11.28.01', 'diffRelease: 优先取非 prerelease 版本');
  eq(preferStable.reason, '本地版本更新', 'diffRelease: 相对稳定版本地更新');

  // ----------------------------------------------------------------- planUpdates
  const installed = {
    'owner/new': { repo: 'owner/new', version: 'v2026.11.01', deployedAt: '2026-11-01T00:00:00Z', source: 'deploy' },
    'owner/old': { repo: 'owner/old', version: 'v2026.11.05', deployedAt: '2026-11-05T00:00:00Z', source: 'deploy' },
    'owner/adopt': { repo: 'owner/adopt', version: 'local', source: 'adopt' },
    'owner/gone': { repo: 'owner/gone', version: 'v1.0.0', source: 'deploy' },
  };
  const releasesByRepo = {
    'owner/new': [release('v2026.11.29.01', '2026-11-29T00:00:00Z')],
    'owner/old': [release('v2026.11.10.01', '2026-11-10T00:00:00Z')],
    'owner/adopt': [release('v2026.11.29.01', '2026-11-29T00:00:00Z')],
    'owner/gone': null,
  };
  const plan = planUpdates({ installed, releasesByRepo });
  eq(plan.updates.length, 2, 'planUpdates: 只收集有新版本的仓库');
  eq(plan.checked, 3, 'planUpdates: adopt 不参与检查');
  eq(plan.skipped, 1, 'planUpdates: 查不到 releases 计入 skipped');
  eq(plan.updates[0].repo, 'owner/new', 'planUpdates: 按 publishedAt 降序（第一项最新）');
  eq(plan.updates[1].repo, 'owner/old', 'planUpdates: 按 publishedAt 降序（第二项较旧）');
  eq(plan.updates[0].tag, 'v2026.11.29.01', 'planUpdates: 输出 tag');
  eq(plan.updates[0].sizeBytes, 12345, 'planUpdates: 输出 sizeBytes');
  ok(Array.isArray(plan.updates[0].assets) && plan.updates[0].assets.length === 1, 'planUpdates: 输出 assets 数组');
  eq(plan.updates[0].reason, '有新版本', 'planUpdates: 输出 reason');
  eq(plan.updates[0].current, 'v2026.11.01', 'planUpdates: 输出 current');

  const emptyPlan = planUpdates({});
  eq(emptyPlan.updates.length, 0, 'planUpdates: 空参数不抛异常');
  eq(emptyPlan.checked, 0, 'planUpdates: 空参数 checked 为 0');
  eq(emptyPlan.skipped, 0, 'planUpdates: 空参数 skipped 为 0');

  const adoptOnly = planUpdates({
    installed: { 'owner/adopt': { repo: 'owner/adopt', version: 'local', source: 'adopt' } },
    releasesByRepo: { 'owner/adopt': [release('v2026.11.29.01', '2026-11-29T00:00:00Z')] },
  });
  eq(adoptOnly.updates.length, 0, 'planUpdates: adopt 条目被跳过');
  eq(adoptOnly.checked, 0, 'planUpdates: adopt 不计入 checked');

  // missing publishedAt sorts last
  const sorted = planUpdates({
    installed: {
      'a/undated': { repo: 'a/undated', version: 'v1.0.0', source: 'deploy' },
      'b/dated': { repo: 'b/dated', version: 'v1.0.0', source: 'deploy' },
    },
    releasesByRepo: {
      'a/undated': [release('v2.0.0', '')],
      'b/dated': [release('v2.0.0', '2026-11-20T00:00:00Z')],
    },
  });
  eq(sorted.updates[0].repo, 'b/dated', 'planUpdates: 缺失 publishedAt 的排最后');
  eq(sorted.updates[1].repo, 'a/undated', 'planUpdates: 缺失 publishedAt 的排最后（末位）');

  // ----------------------------------------------------------------- shouldCheck
  eq(shouldCheck({ updates: { autoCheck: false } }), false, 'shouldCheck: autoCheck=false 直接 false');
  eq(shouldCheck({}), true, 'shouldCheck: 没有 settings 也返回 true');
  eq(shouldCheck({ updates: {} }, Date.now()), true, 'shouldCheck: lastCheckAt 为空 -> true');
  eq(shouldCheck({ updates: { lastCheckAt: 'not-a-date' } }), true, 'shouldCheck: 非法日期 -> true');

  const now = Date.parse('2026-11-29T12:00:00Z');
  eq(
    shouldCheck({ updates: { lastCheckAt: '2026-11-29T11:30:00Z' } }, now),
    false,
    'shouldCheck: 30 分钟前检查过（默认 60 分钟）-> false'
  );
  eq(
    shouldCheck({ updates: { lastCheckAt: '2026-11-29T10:30:00Z' } }, now),
    true,
    'shouldCheck: 90 分钟前检查过 -> true'
  );
  eq(
    shouldCheck({ updates: { intervalMinutes: 'abc', lastCheckAt: '2026-11-29T11:30:00Z' } }, now),
    false,
    'shouldCheck: intervalMinutes 非法按 60 分钟'
  );
  eq(
    shouldCheck({ updates: { intervalMinutes: 1, lastCheckAt: '2026-11-29T11:58:00Z' } }, now),
    false,
    'shouldCheck: intervalMinutes 最小 5 分钟（2 分钟前 -> false）'
  );
  eq(
    shouldCheck({ updates: { intervalMinutes: 1, lastCheckAt: '2026-11-29T11:54:00Z' } }, now),
    true,
    'shouldCheck: intervalMinutes 最小 5 分钟（6 分钟前 -> true）'
  );
  eq(
    shouldCheck({ updates: { intervalMinutes: 0, lastCheckAt: '2026-11-29T11:30:00Z' } }, now),
    false,
    'shouldCheck: intervalMinutes 为 0 视为非法，按 60 分钟'
  );
  eq(
    shouldCheck({ updates: { intervalMinutes: 5, lastCheckAt: '2026-11-29T11:55:00Z' } }, now),
    true,
    'shouldCheck: 恰好达到 5 分钟 -> true'
  );

  // ---------------------------------------------------------- formatUpdateSummary
  eq(formatUpdateSummary([]), '所有仓库都是最新版本', 'formatUpdateSummary: 0 个');
  eq(formatUpdateSummary(null), '所有仓库都是最新版本', 'formatUpdateSummary: 非数组按 0 个');
  eq(
    formatUpdateSummary([
      { repo: 'VIctory-NVIDIA', latest: 'v2026.11.29.01' },
      { repo: 'cool_fox', latest: 'v2026.11.30.01' },
    ]),
    '2 个仓库有新版本：VIctory-NVIDIA v2026.11.29.01、cool_fox v2026.11.30.01',
    'formatUpdateSummary: 2 个仓库的单行文案'
  );
  eq(
    formatUpdateSummary([
      { repo: 'a/1', latest: 'v1' },
      { repo: 'b/2', latest: 'v2' },
      { repo: 'c/3', latest: 'v3' },
      { repo: 'd/4', latest: 'v4' },
    ]),
    '4 个仓库有新版本：a/1 v1、b/2 v2、c/3 v3 等',
    'formatUpdateSummary: 超过 3 个只列前 3 个并加 等'
  );

  console.log('全部通过');
  console.log(`断言数：${passed}`);
}

try {
  main();
} catch (err) {
  console.error('测试失败：', err && err.message ? err.message : err);
  if (err && err.stack) console.error(err.stack.split('\n').slice(1, 4).join('\n'));
  process.exitCode = 1;
}
