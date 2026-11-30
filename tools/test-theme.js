#!/usr/bin/env node
'use strict';
/**
 * Theme engine checks: hex parsing, palette derivation, contrast guarantees,
 * and the disk cache in ThemeStore. Runs without Electron (nativeImage is
 * stubbed) so it works in CI and in plain node.
 */
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const theme = require('../src/main/theme');

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.log(`  ✗ ${name}\n    ${err.message}`);
    process.exitCode = 1;
  }
}

console.log('主题引擎：');

check('hexToRgb 解析 6 位与 3 位', () => {
  assert.deepStrictEqual(theme.hexToRgb('#d98aa8'), { r: 217, g: 138, b: 168 });
  assert.deepStrictEqual(theme.hexToRgb('#abc'), { r: 170, g: 187, b: 204 });
  assert.deepStrictEqual(theme.hexToRgb('d98aa8'), { r: 217, g: 138, b: 168 });
  assert.strictEqual(theme.hexToRgb('nope'), null);
  assert.strictEqual(theme.hexToRgb(''), null);
});

check('buildTheme 输出全部 16 个键', () => {
  const t = theme.buildTheme({ r: 30, g: 120, b: 200 });
  for (const key of [
    'primary', 'hover', 'active', 'soft', 'line', 'bg', 'titlebar', 'surface',
    'surfaceHover', 'plum', 'plumSoft', 'ink', 'inkSoft', 'luminance', 'dark', 'source',
  ]) {
    assert.ok(key in t, `缺少 ${key}`);
  }
  assert.strictEqual(t.source, 'auto');
});

check('主色亮度被夹到可读区间', () => {
  for (const rgb of [
    { r: 5, g: 5, b: 5 },
    { r: 250, g: 250, b: 250 },
    { r: 255, g: 0, b: 0 },
    { r: 0, g: 128, b: 0 },
  ]) {
    const t = theme.buildTheme(rgb);
    assert.ok(t.luminance > 0.05 && t.luminance < 0.85, `亮度越界 ${t.luminance}`);
    const hsl = theme.rgbToHsl(theme.hexToRgb(t.primary));
    // Hex rounding moves s/l by a few 1e-3, so compare with a small tolerance.
    assert.ok(hsl.l >= 0.42 - 5e-3 && hsl.l <= 0.72 + 5e-3, `主色亮度 ${hsl.l}`);
    assert.ok(hsl.s >= 0.34 - 5e-3 && hsl.s <= 0.82 + 5e-3, `主色饱和度 ${hsl.s}`);
  }
});

check('文字与背景的对比度达标', () => {
  const cases = [
    { r: 30, g: 120, b: 200 },
    { r: 217, g: 138, b: 168 },
    { r: 250, g: 220, b: 120 },
    { r: 20, g: 40, b: 30 },
  ];
  for (const rgb of cases) {
    const t = theme.buildTheme(rgb);
    const plumOnBg = theme.contrast(theme.hexToRgb(t.plum), theme.hexToRgb(t.bg));
    const inkOnBg = theme.contrast(theme.hexToRgb(t.ink), theme.hexToRgb(t.bg));
    assert.ok(plumOnBg >= 4.4, `plum 对比度 ${plumOnBg.toFixed(2)}`);
    assert.ok(inkOnBg >= 8, `ink 对比度 ${inkOnBg.toFixed(2)}`);
  }
});

check('同一主色结果稳定（可缓存）', () => {
  const a = theme.buildTheme({ r: 120, g: 80, b: 200 });
  const b = theme.buildTheme({ r: 120, g: 80, b: 200 });
  assert.deepStrictEqual(a, b);
});

check('DEFAULT_THEME 保持原粉色', () => {
  assert.strictEqual(theme.DEFAULT_THEME.source, 'default');
  assert.strictEqual(theme.DEFAULT_THEME.primary, '#d98aa8');
});

check('ThemeStore 缓存命中并落盘', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'theme-test-'));
  const store = new theme.ThemeStore({ dataDir: dir, log: () => {} });
  // A 1x1 blue PNG, decoded by a stub nativeImage so no Electron is needed.
  const file = path.join(dir, 'blue.png');
  fs.writeFileSync(file, Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ));
  const stub = {
    createFromPath(p) {
      if (!fs.existsSync(p)) return { isEmpty: () => true };
      return {
        isEmpty: () => false,
        resize: () => ({
          toBitmap: () => {
            const buf = Buffer.alloc(64 * 64 * 4);
            for (let i = 0; i < 64 * 64; i += 1) {
              buf[i * 4] = 200; // B
              buf[i * 4 + 1] = 80; // G
              buf[i * 4 + 2] = 20; // R
              buf[i * 4 + 3] = 255;
            }
            return buf;
          },
        }),
      };
    },
  };
  const first = store.get(file, { nativeImage: stub });
  assert.ok(first && first.primary, '首次分析应返回主题');
  assert.ok(fs.existsSync(path.join(dir, 'cache', 'themes.json')), '应写出缓存文件');
  const second = store.get(file, { nativeImage: stub });
  assert.deepStrictEqual(second, first, '缓存命中结果应一致');
  const missing = store.get(path.join(dir, 'nope.png'), { nativeImage: stub });
  assert.strictEqual(missing, null, '缺图应返回 null');
  fs.rmSync(dir, { recursive: true, force: true });
});

console.log(`\n${process.exitCode ? '存在失败' : '全部通过'}（${passed} 项）`);
