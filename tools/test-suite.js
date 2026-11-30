'use strict';
/**
 * Runs every offline test script and reports one summary.
 *
 *   node tools/test-suite.js
 *
 * Each test file is a standalone node script that prints its own assertions and
 * exits non-zero on failure; this runner just keeps them in one place so a
 * regression is never missed because a script was forgotten.
 */
const path = require('path');
const { spawnSync } = require('child_process');

const TESTS = [
  ['适配清单与引擎', 'test-all.js'],
  ['崩溃码与 Series S 降级', 'test-crash-fallback.js'],
  ['静默启动计划', 'test-silent-start.js'],
  ['自动探测解析器', 'test-profile.js'],
  ['清空清单后的端到端适配', 'test-adapt-e2e.js'],
  ['全新安装（只靠随包清单）', 'test-fresh-install.js'],
  ['网络代理路由回退', 'test-net-routes.js'],
  ['源码仓库（clone）识别', 'test-clones.js'],
  ['主题色提取', 'test-theme.js'],
  ['场景壁纸协议', 'test-scene-store.js'],
  ['Wallpaper Engine 探测', 'test-wallpaper-engine.js'],
  ['更新检查', 'test-updates.js'],
  ['静默启动引擎', 'test-headless.js'],
];

const root = path.resolve(__dirname, '..');
const results = [];
let failed = 0;

for (const [label, file] of TESTS) {
  const abs = path.join(__dirname, file);
  const res = spawnSync(process.execPath, [abs], {
    cwd: root,
    encoding: 'utf8',
    timeout: 300000,
    env: process.env,
  });
  const out = `${res.stdout || ''}${res.stderr || ''}`;
  const tail = out.trim().split('\n').filter(Boolean).slice(-1)[0] || '(无输出)';
  const ok = res.status === 0;
  if (!ok) failed += 1;
  results.push({ label, file, ok, tail, status: res.status, error: res.error?.message || '' });
  console.log(`${ok ? '✓' : '✗'} ${label.padEnd(22, ' ')} ${tail}`);
}

console.log(`\n${results.length - failed}/${results.length} 个测试脚本通过`);
if (failed) {
  console.log('\n失败详情：');
  for (const r of results.filter((x) => !x.ok)) {
    console.log(`  ${r.file}: exit=${r.status} ${r.error}`);
    console.log(`    ${r.tail}`);
  }
}
process.exit(failed ? 1 : 0);
