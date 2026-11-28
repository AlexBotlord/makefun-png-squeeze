// png-squeeze-01 entry: lossless PNG re-packing with the smallest file it can find.
//
// For each screenshot it tries every PNG form that holds the pixels exactly (a palette, grey, grey+alpha, RGB or
// RGBA, with a tRNS key where one transparent value allows it), every filter choice the kit's screen uses (a fixed
// filter, the minimum-sum and fewest-pairs heuristics, and brute force), screens them with zlib, then writes the
// winner with libdeflate 12 and, for one-byte-per-pixel forms, zopfli, keeping the smaller stream. Both compressors
// are WebAssembly modules committed next to this file, so the program needs no packages and no network.
//
// The filtering, form selection and PNG utilities are adapted from make.fun's png-squeeze-01 kit (MIT).

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync, deflateSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { zlib as libdeflateZlib } from './libdeflate.js';

const require = createRequire(import.meta.url);
const { zlib: zopfliZlib } = require('./zopfli-wrapper.cjs');

// --------------------------------------------------------------------------------------------- PNG chunks and CRC

const CRC = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC[n] = c >>> 0;
}

function crc32(b) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const n = data.length;
  const out = new Uint8Array(12 + n);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, n);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + n, crc32(out.subarray(4, 8 + n)));
  return out;
}

const IHDR = (w, h, ct) => {
  const b = new Uint8Array(13);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, w);
  dv.setUint32(4, h);
  b[8] = 8;
  b[9] = ct;
  return b;
};

// --------------------------------------------------------------------------------------------- PNG decode

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function unfilterRow(ft, src, prev, bpp, dst) {
  for (let i = 0; i < src.length; i++) {
    const a = i >= bpp ? dst[i - bpp] : 0;
    const b = prev ? prev[i] : 0;
    const c = prev && i >= bpp ? prev[i - bpp] : 0;
    let add = 0;
    if (ft === 1) add = a;
    else if (ft === 2) add = b;
    else if (ft === 3) add = (a + b) >> 1;
    else if (ft === 4) add = paeth(a, b, c);
    dst[i] = (src[i] + add) & 255;
  }
}

function decodePng(bytes) {
  let p = 8;
  let w = 0, h = 0, depth = 0, ct = 0, interlace = 0;
  let plte = null, trns = null;
  const idat = [];
  while (p + 8 <= bytes.length) {
    const len = ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0;
    const type = String.fromCharCode(bytes[p + 4], bytes[p + 5], bytes[p + 6], bytes[p + 7]);
    const data = bytes.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      w = dv.getUint32(0);
      h = dv.getUint32(4);
      depth = data[8];
      ct = data[9];
      interlace = data[12];
    } else if (type === 'PLTE') plte = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8 || interlace !== 0) throw new Error('unsupported input PNG');
  let total = 0;
  for (const d of idat) total += d.length;
  const comp = new Uint8Array(total);
  let off = 0;
  for (const d of idat) { comp.set(d, off); off += d.length; }
  const raw = inflateSync(comp);
  const bpp = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct];
  const stride = w * bpp;
  const samples = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const at = y * (stride + 1);
    const ft = raw[at];
    const src = raw.subarray(at + 1, at + 1 + stride);
    const dst = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y ? samples.subarray((y - 1) * stride, y * stride) : null;
    unfilterRow(ft, src, prev, bpp, dst);
  }
  const n = w * h;
  const rgba = new Uint8Array(n * 4);
  if (ct === 6) {
    rgba.set(samples);
  } else if (ct === 2) {
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      rgba[i * 4] = samples[j];
      rgba[i * 4 + 1] = samples[j + 1];
      rgba[i * 4 + 2] = samples[j + 2];
      rgba[i * 4 + 3] = 255;
    }
    if (trns) {
      const r = trns[1], g = trns[3], b = trns[5];
      for (let i = 0; i < n; i++) {
        if (rgba[i * 4] === r && rgba[i * 4 + 1] === g && rgba[i * 4 + 2] === b) rgba[i * 4 + 3] = 0;
      }
    }
  } else if (ct === 0) {
    for (let i = 0; i < n; i++) {
      const g = samples[i];
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = 255;
    }
    if (trns) {
      const key = trns[1];
      for (let i = 0; i < n; i++) if (samples[i] === key) rgba[i * 4 + 3] = 0;
    }
  } else if (ct === 4) {
    for (let i = 0, j = 0; i < n; i++, j += 2) {
      const g = samples[j];
      rgba[i * 4] = g;
      rgba[i * 4 + 1] = g;
      rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = samples[j + 1];
    }
  } else if (ct === 3) {
    for (let i = 0; i < n; i++) {
      const k = samples[i];
      rgba[i * 4] = plte[k * 3];
      rgba[i * 4 + 1] = plte[k * 3 + 1];
      rgba[i * 4 + 2] = plte[k * 3 + 2];
      rgba[i * 4 + 3] = trns && k < trns.length ? trns[k] : 255;
    }
  } else throw new Error('unsupported colour type');
  return { width: w, height: h, rgba };
}

// --------------------------------------------------------------------------------------------- forms and filters

function wordsOf(rgba) {
  const at = rgba.byteOffset % 4 === 0 ? rgba : rgba.slice();
  return new Uint32Array(at.buffer, at.byteOffset, at.length >>> 2);
}

function analyse(rgba) {
  const n = rgba.length >>> 2;
  const u32 = wordsOf(rgba);
  let opaque = true;
  let grey = true;
  const counts = new Map();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = u32[i];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  const colours = many ? null : [...counts.keys()].map((c) => {
    const b = new Uint8Array(Uint32Array.of(c).buffer);
    return { rgba: [b[0], b[1], b[2], b[3]], word: c, count: counts.get(c) };
  });
  return { opaque, grey, colours };
}

function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function samplesOf(rgba, ct) {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 3];
    } else {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 1];
      out[s + 2] = rgba[d + 2];
    }
  }
  return out;
}

function paletteOrder(colours, order) {
  const lum = (c) => 299 * c.rgba[0] + 587 * c.rgba[1] + 114 * c.rgba[2];
  return [...colours].sort((x, y) => {
    const ta = x.rgba[3] === 255 ? 1 : 0;
    const tb = y.rgba[3] === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.rgba[3] !== y.rgba[3]) return x.rgba[3] - y.rgba[3];
    if (order === 'luminance') return lum(x) - lum(y) || x.word - y.word;
    return y.count - x.count || x.word - y.word;
  });
}

function paletteForm(rgba, colours, order) {
  const entries = paletteOrder(colours, order);
  const index = new Map(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.rgba[0];
    plte[i * 3 + 1] = c.rgba[1];
    plte[i * 3 + 2] = c.rgba[2];
    if (c.rgba[3] !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.rgba[3]);
  const n = rgba.length >>> 2;
  const u32 = wordsOf(rgba);
  const indices = new Uint8Array(n);
  for (let i = 0; i < n; i++) indices[i] = index.get(u32[i]);
  return { plte, trns, indices };
}

const SCREEN = { level: 6, memLevel: 8 };
const BRUTE_CONTEXT = 32768;
const BRUTE_LEVEL = 4;

function pairsOf(row, seen, stamp) {
  let n = 0;
  for (let i = 1; i < row.length; i++) {
    const pair = (row[i - 1] << 8) | row[i];
    if (seen[pair] !== stamp) {
      seen[pair] = stamp;
      n++;
    }
  }
  return n;
}

function filterRow(type, cur, prev, bpp, out) {
  for (let i = 0; i < cur.length; i++) {
    const a = i >= bpp ? cur[i - bpp] : 0;
    const b = prev ? prev[i] : 0;
    const c = prev && i >= bpp ? prev[i - bpp] : 0;
    let v;
    if (type === 0) v = cur[i];
    else if (type === 1) v = cur[i] - a;
    else if (type === 2) v = cur[i] - b;
    else if (type === 3) v = cur[i] - ((a + b) >> 1);
    else v = cur[i] - paeth(a, b, c);
    out[i] = v & 255;
  }
}

function filtered(samples, width, height, bpp, choice) {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trial = Array.from({ length: 5 }, (_, t) => {
    const row = new Uint8Array(stride + 1);
    row[0] = t;
    return row;
  });
  const seen = new Uint32Array(65536);
  let stamp = 0;
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    if (typeof choice === 'number') {
      raw[at] = choice;
      filterRow(choice, cur, prev, bpp, raw.subarray(at + 1, at + 1 + stride));
      continue;
    }
    const before = raw.subarray(Math.max(0, at - BRUTE_CONTEXT), at);
    let type = 0;
    let best = Infinity;
    for (let t = 0; t < 5; t++) {
      filterRow(t, cur, prev, bpp, trial[t].subarray(1));
      let cost;
      if (choice === 'minsum') {
        cost = 0;
        const row = trial[t];
        for (let i = 1; i < row.length; i++) cost += row[i] < 128 ? row[i] : 256 - row[i];
      } else if (choice === 'pairs') cost = pairsOf(trial[t].subarray(1), seen, ++stamp);
      else cost = deflateSync(trial[t], before.length === 0 ? { level: BRUTE_LEVEL, memLevel: 9 } : { level: BRUTE_LEVEL, memLevel: 9, dictionary: before }).length;
      if (cost < best) {
        best = cost;
        type = t;
      }
    }
    raw.set(trial[type], at);
  }
  return raw;
}

const FILTERS = {
  palette: [0],
  paletteByLuminance: [0, 'minsum', 'brute'],
  channels: [0, 1, 2, 4, 'minsum', 'pairs', 'brute'],
};

function formsOf(rgba) {
  const { opaque, grey, colours } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    for (const [order, filters] of [
      ['count', FILTERS.palette],
      ['luminance', FILTERS.paletteByLuminance],
    ]) {
      const p = paletteForm(rgba, colours, order);
      forms.push({ colourType: 3, bpp: 1, samples: p.indices, plte: p.plte, trns: p.trns, filters });
    }
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct;
  let trns = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  forms.push({ colourType: ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns, filters: FILTERS.channels });
  return forms;
}

const chunkBytes = (form) =>
  (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);

function pngOfForm(width, height, form, idat) {
  const chunks = [chunk('IHDR', IHDR(width, height, form.colourType))];
  if (form.plte !== null) chunks.push(chunk('PLTE', form.plte));
  if (form.trns !== null) chunks.push(chunk('tRNS', form.trns));
  chunks.push(chunk('IDAT', idat));
  chunks.push(chunk('IEND', new Uint8Array(0)));
  let total = 8 + chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  out.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  let at = 8;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

// --------------------------------------------------------------------------------------------- compressors

function zopfli(input, iterations) {
  return new Promise((resolve, reject) => {
    zopfliZlib(input, { numiterations: iterations, blocksplitting: true, blocksplittingmax: 15 }, (err, out) => {
      if (err) reject(err);
      else resolve(out);
    });
  });
}

function bestOfForm(form, width, height) {
  let best = null;
  for (const choice of form.filters) {
    const data = filtered(form.samples, width, height, form.bpp, choice);
    const z = deflateSync(data, SCREEN).length;
    if (best === null || z < best.z) best = { data, choice, z };
  }
  return best;
}

async function compressImage(width, height, rgba) {
  const forms = formsOf(rgba);
  const screened = forms.map((form) => {
    const best = bestOfForm(form, width, height);
    return { form, data: best.data, z: best.z + chunkBytes(form) };
  });
  const candidates = [];
  const one = screened.filter((c) => c.form.bpp === 1).sort((a, b) => a.z - b.z);
  if (one.length) {
    const c = one[0];
    const z = await zopfli(c.data, 4);
    candidates.push({ form: c.form, idat: z, bytes: z.length + chunkBytes(c.form) });
    const ld = libdeflateZlib(c.data, 12);
    candidates.push({ form: c.form, idat: ld, bytes: ld.length + chunkBytes(c.form) });
  }
  for (const c of screened) {
    if (c.form.bpp === 1) continue;
    const ld = libdeflateZlib(c.data, 12);
    candidates.push({ form: c.form, idat: ld, bytes: ld.length + chunkBytes(c.form) });
  }
  candidates.sort((a, b) => a.bytes - b.bytes);
  const win = candidates[0];
  return pngOfForm(width, height, win.form, win.idat);
}

// --------------------------------------------------------------------------------------------- main

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(I).sort()) {
  const bytes = new Uint8Array(readFileSync(join(I, id, 'image.png')));
  const image = decodePng(bytes);
  const png = await compressImage(image.width, image.height, image.rgba);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'image.png'), png);
}
