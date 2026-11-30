'use strict';
const fs = require('fs');
const path = require('path');
const { readGifFrame } = require('../src/main/gif');

const root = 'E:\\SteamLibrary\\steamapps\\workshop\\content\\431960';
const ids = process.argv.slice(2);
const targets = ids.length ? ids : ['3451671023', '2359043440'];

for (const id of targets) {
  const file = path.join(root, id, 'preview.gif');
  if (!fs.existsSync(file)) {
    console.log(id, 'no preview.gif');
    continue;
  }
  const buffer = fs.readFileSync(file);
  const started = Date.now();
  const frame = readGifFrame(buffer);
  if (!frame) {
    console.log(id, 'DECODE FAILED');
    continue;
  }
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < frame.data.length; i += 4) {
    if (frame.data[i + 3] < 128) continue;
    r += frame.data[i];
    g += frame.data[i + 1];
    b += frame.data[i + 2];
    n += 1;
  }
  console.log(
    id,
    `${frame.width}x${frame.height}`,
    'px',
    n,
    'avg',
    Math.round(r / n),
    Math.round(g / n),
    Math.round(b / n),
    `${Date.now() - started}ms`,
  );
}
