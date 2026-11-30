'use strict';
/**
 * Silent-launch detection smoke test.
 *   node tools/test-headless.js
 *
 * Only `--help` probes are spawned here; no game is ever started.
 */
const fs = require('fs');
const path = require('path');

const { detectSilentPlan, findCandidates, formatPlan } = require('../src/main/engine/headless');

function portsDir() {
  const local = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Local');
  return path.join(local, 'LauncherVI', 'ports');
}

function biggestExe(dir) {
  let best = '';
  let bestSize = -1;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) continue;
    if (!/\.exe$/i.test(entry.name)) continue;
    const size = fs.statSync(abs).size;
    if (size > bestSize) {
      bestSize = size;
      best = entry.name;
    }
  }
  return best;
}

async function main() {
  const root = portsDir();
  if (!fs.existsSync(root)) {
    console.log(`跳过：本机还没有部署任何端口（${root}）`);
    console.log('全部通过');
    return;
  }
  const ports = fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  const plans = new Map();
  for (const name of ports) {
    const portDir = path.join(root, name);
    const exe = biggestExe(portDir);
    const plan = await detectSilentPlan({ portDir, exe });
    plans.set(name, plan);
    console.log(`- ${name}: ${formatPlan(plan)}`);
  }

  let failed = '';
  const fail = (msg) => {
    if (!failed) failed = msg;
  };
  const find = (re) => {
    for (const [name, plan] of plans) if (re.test(name)) return { name, plan };
    return null;
  };

  const scarlett = find(/ScarlettPort/i);
  if (scarlett) {
    if (!scarlett.plan.ok) fail(`${scarlett.name} 没有探测到静默方案`);
    else if (!/ScarlettPort-Runtime/i.test(scarlett.plan.exe || '')) fail(`${scarlett.name} 静默入口不是 runtime`);
  } else {
    console.log('跳过 ScarlettPort 断言（未部署）');
  }

  const leonida = find(/leonida/i);
  if (leonida) {
    if (!leonida.plan.ok) fail(`${leonida.name} 没有探测到静默方案`);
    else if (!/leonida/i.test(leonida.plan.exe || '')) fail(`${leonida.name} 静默入口不对`);
  } else {
    console.log('跳过 leonida 断言（未部署）');
  }

  const victory = find(/VIctory-NVIDIA/i);
  if (victory) {
    if (!victory.plan.ok) fail(`${victory.name} 没有探测到静默方案`);
    else if (!Array.isArray(victory.plan.args) || victory.plan.args[0] !== 'play') fail(`${victory.name} 参数不是 play`);
  } else {
    console.log('跳过 VIctory 断言（未部署）');
  }

  if (scarlett) {
    const cands = findCandidates(path.join(root, scarlett.name));
    if (!cands.length) fail('findCandidates 没有返回候选');
    else if (!cands.some((c) => /^runtime\//.test(c.rel))) fail('findCandidates 没找到 runtime/ 下的程序');
    else console.log(`candidates(${scarlett.name}): ${cands.slice(0, 4).map((c) => c.rel).join(', ')}`);
  }

  console.log(failed ? `失败: ${failed}` : '全部通过');
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`失败: ${err.stack || err.message}`);
  process.exitCode = 1;
});
