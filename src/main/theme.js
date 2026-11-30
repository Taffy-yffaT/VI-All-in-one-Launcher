'use strict';
/**
 * Accent extraction.
 *
 * Every Wallpaper Engine project has its own palette, so a fixed pink shell
 * fights most of them. We read the wallpaper's preview frame, build a colour
 * histogram, and hand the biggest meaningful colour back as the accent. All
 * shell colours (backgrounds, borders, hovers, text) are derived from that one
 * colour with plain HSL maths, so the whole UI re-tints coherently.
 *
 * "Meaningful" matters: a photo of a night sky is 80% near-black and a shot of
 * snow is 80% near-white. Those are backgrounds, not accents, so buckets that
 * are almost white / almost black / almost grey are excluded before picking.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readGifFrame, isGifBuffer } = require('./gif');

const DEFAULT_PRIMARY = { r: 217, g: 138, b: 168 }; // #d98aa8, the original pink
const CACHE_FILE = 'themes.json';
const CACHE_LIMIT = 96;

// ─────────────────────────────────────────────────────────── colour maths ──
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function rgbToHsl(r, g, b) {
  // Accept both rgbToHsl(r,g,b) and rgbToHsl({r,g,b}) so callers can hand over
  // the object returned by hexToRgb() without unpacking it.
  if (r && typeof r === 'object') {
    const rgb = r;
    r = rgb.r;
    g = rgb.g;
    b = rgb.b;
  }
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return { h: h * 360, s, l };
}

function hslToRgb(h, s, l) {
  const hn = ((h % 360) + 360) % 360 / 360;
  if (s === 0) {
    const v = Math.round(l * 255);
    return { r: v, g: v, b: v };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue = (t) => {
    let tn = t;
    if (tn < 0) tn += 1;
    if (tn > 1) tn -= 1;
    if (tn < 1 / 6) return p + (q - p) * 6 * tn;
    if (tn < 1 / 2) return q;
    if (tn < 2 / 3) return p + (q - p) * (2 / 3 - tn) * 6;
    return p;
  };
  return {
    r: Math.round(hue(hn + 1 / 3) * 255),
    g: Math.round(hue(hn) * 255),
    b: Math.round(hue(hn - 1 / 3) * 255),
  };
}

const hex2 = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
const toHex = ({ r, g, b }) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/** '#rrggbb' | '#rgb' -> {r,g,b} (null when the string is not a hex colour). */
function hexToRgb(value) {
  const raw = String(value || '').trim().replace(/^#/, '');
  if (raw.length === 3) {
    const [r, g, b] = raw.split('').map((c) => parseInt(c + c, 16));
    return Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) ? { r, g, b } : null;
  }
  if (raw.length !== 6) return null;
  const num = parseInt(raw, 16);
  if (!Number.isFinite(num)) return null;
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

function mix(a, b, t) {
  const k = clamp(t, 0, 1);
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

const WHITE = { r: 255, g: 255, b: 255 };
const BLACK = { r: 0, g: 0, b: 0 };

/** sRGB relative luminance, 0 = black, 1 = white. */
function luminance({ r, g, b }) {
  const f = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** Walk lightness down until `fg` is readable on `bg`. */
function readableOn(fg, bg, target = 4.6) {
  const hsl = rgbToHsl(fg.r, fg.g, fg.b);
  let l = hsl.l;
  for (let i = 0; i < 40 && l > 0.02; i += 1) {
    const candidate = hslToRgb(hsl.h, hsl.s, l);
    if (contrast(candidate, bg) >= target) return candidate;
    l -= 0.02;
  }
  return hslToRgb(hsl.h, Math.max(hsl.s, 0.25), 0.12);
}

// ────────────────────────────────────────────────────────── theme builder ──
/**
 * Turn one accent colour into the full CSS variable set the shell uses.
 * Kept in one place so `styles.css` only ever references variables.
 */
function buildTheme(primary, { dark = false } = {}) {
  const base = {
    r: clamp(primary.r, 0, 255),
    g: clamp(primary.g, 0, 255),
    b: clamp(primary.b, 0, 255),
  };
  const hsl = rgbToHsl(base.r, base.g, base.b);
  // A washed-out accent makes for a grey launcher: push saturation into a
  // usable band, and keep it light enough to read as a "pink" surface.
  const sat = clamp(Math.max(hsl.s, 0.34), 0.34, 0.82);
  const accent = hslToRgb(hsl.h, sat, clamp(hsl.l, 0.42, 0.72));
  const accentHover = hslToRgb(hsl.h, sat, clamp(hsl.l - 0.05, 0.34, 0.66));
  const accentActive = hslToRgb(hsl.h, sat, clamp(hsl.l - 0.11, 0.28, 0.6));

  const bg = mix(accent, WHITE, 0.945);
  const titlebar = mix(accent, WHITE, 0.972);
  const surface = mix(accent, WHITE, 0.9);
  const surfaceHover = mix(accent, WHITE, 0.84);
  const soft = mix(accent, WHITE, 0.86);
  const line = mix(accent, WHITE, 0.7);

  const plum = readableOn(mix(accent, BLACK, 0.12), bg, 4.6);
  const plumSoft = mix(plum, WHITE, 0.42);
  const ink = readableOn(mix(accent, BLACK, 0.55), bg, 12);
  const inkSoft = readableOn(mix(accent, BLACK, 0.3), bg, 7);

  return {
    primary: toHex(accent),
    hover: toHex(accentHover),
    active: toHex(accentActive),
    soft: toHex(soft),
    line: toHex(line),
    bg: toHex(bg),
    titlebar: toHex(titlebar),
    surface: toHex(surface),
    surfaceHover: toHex(surfaceHover),
    plum: toHex(plum),
    plumSoft: toHex(plumSoft),
    ink: toHex(ink),
    inkSoft: toHex(inkSoft),
    // lets the shell decide whether glass panels need the dark variant
    luminance: Number(luminance(accent).toFixed(3)),
    dark: Boolean(dark),
    source: 'auto',
  };
}

const DEFAULT_THEME = { ...buildTheme(DEFAULT_PRIMARY), source: 'default' };

// ─────────────────────────────────────────────────────── image histogram ──
/**
 * Read a picture and return {primary, luminance, coverage} — `coverage` is the
 * share of meaningful pixels the winning bucket covers, for diagnostics.
 */
/**
 * Build the colour histogram from raw pixels. `channelOrder` is 'bgra' for
 * Electron's `toBitmap()` output and 'rgba' for our own GIF decoder.
 */
function histogram(bitmap, channelOrder = 'bgra') {
  const buckets = new Map();
  let pixels = 0;
  let lumaSum = 0;
  const bgra = channelOrder === 'bgra';
  for (let i = 0; i + 3 < bitmap.length; i += 4) {
    const b = bgra ? bitmap[i] : bitmap[i + 2];
    const g = bitmap[i + 1];
    const r = bgra ? bitmap[i + 2] : bitmap[i];
    const a = bitmap[i + 3];
    if (a < 128) continue;
    pixels += 1;
    lumaSum += luminance({ r, g, b });
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const hit = buckets.get(key);
    if (hit) {
      hit.n += 1;
      hit.r += r;
      hit.g += g;
      hit.b += b;
    } else {
      buckets.set(key, { n: 1, r, g, b });
    }
  }
  if (!pixels) return null;

  let best = null;
  let bestWeight = -1;
  let bestCoverage = 0;
  let total = 0;
  for (const hit of buckets.values()) {
    const color = { r: hit.r / hit.n, g: hit.g / hit.n, b: hit.b / hit.n };
    const { s, l } = rgbToHsl(color.r, color.g, color.b);
    const share = hit.n / pixels;
    total += share;
    // Backgrounds are not accents: near-white, near-black and greyish buckets
    // are only used when nothing else exists.
    const meaningful = l > 0.1 && l < 0.92 && s > 0.12;
    const weight = share * (meaningful ? 1 + s * 0.9 : 0.05);
    if (weight > bestWeight) {
      bestWeight = weight;
      best = color;
      bestCoverage = share;
    }
  }

  return {
    primary: best || DEFAULT_PRIMARY,
    luminance: lumaSum / pixels,
    coverage: Number(bestCoverage.toFixed(3)),
    buckets: buckets.size,
    pixels,
    total: Number(total.toFixed(3)),
  };
}

/**
 * Chromium's nativeImage cannot decode GIF, but plenty of Wallpaper Engine
 * projects ship `preview.gif`. Decode the first frame ourselves in that case.
 */
function analyzeGif(file) {
  let buffer;
  try {
    buffer = fs.readFileSync(file);
  } catch {
    return null;
  }
  if (!isGifBuffer(buffer)) return null;
  const frame = readGifFrame(buffer);
  if (!frame) return null;
  return histogram(frame.data, 'rgba');
}

function analyzeFile(file, { nativeImage } = {}) {
  if (!file || !fs.existsSync(file)) return null;

  // GIF first: nativeImage silently returns an empty image for it.
  if (/\.gif$/i.test(file)) {
    const gif = analyzeGif(file);
    if (gif) return gif;
  }

  let img = nativeImage;
  if (!img) {
    try {
      img = require('electron').nativeImage;
    } catch {
      img = null;
    }
  }
  if (!img) return analyzeGif(file);

  let image;
  try {
    image = img.createFromPath(file);
  } catch {
    return analyzeGif(file);
  }
  if (!image || image.isEmpty()) return analyzeGif(file);
  // 64px is plenty for a palette and keeps toBitmap() at a few KB.
  const small = image.resize({ width: 64, height: 64, quality: 'good' });
  const bitmap = small.toBitmap(); // BGRA
  if (!bitmap || bitmap.length < 4) return analyzeGif(file);
  return histogram(bitmap, 'bgra');
}

// ──────────────────────────────────────────────────────────────── cache ──
class ThemeStore {
  constructor({ dataDir, log } = {}) {
    this.log = log || (() => {});
    this.file = path.join(String(dataDir || '.'), 'cache', CACHE_FILE);
    this.map = {};
    this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object') this.map = raw;
    } catch {
      this.map = {};
    }
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const entries = Object.entries(this.map).slice(-CACHE_LIMIT);
      fs.writeFileSync(this.file, JSON.stringify(Object.fromEntries(entries), null, 0));
    } catch (err) {
      this.log(`save failed: ${err.message}`);
    }
  }

  keyFor(file) {
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return '';
    }
    return crypto.createHash('sha1').update(`${file}|${stat.size}|${stat.mtimeMs}`).digest('hex').slice(0, 24);
  }

  /** Cached or freshly computed theme for a picture. Never throws. */
  get(file, { nativeImage, force = false } = {}) {
    const key = this.keyFor(file);
    if (!key) return null;
    if (!force && this.map[key]) return this.map[key];
    const analysis = analyzeFile(file, { nativeImage });
    if (!analysis) return null;
    const theme = {
      ...buildTheme(analysis.primary, { dark: analysis.luminance < 0.34 }),
      coverage: analysis.coverage,
      key,
      at: Date.now(),
    };
    this.map[key] = theme;
    this.save();
    this.log(`theme ${path.basename(file)} -> ${theme.primary} (cover ${(theme.coverage * 100).toFixed(1)}%)`);
    return theme;
  }
}

module.exports = {
  ThemeStore,
  analyzeFile,
  buildTheme,
  hexToRgb,
  DEFAULT_THEME,
  DEFAULT_PRIMARY,
  toHex,
  luminance,
  contrast,
  rgbToHsl,
  hslToRgb,
};
