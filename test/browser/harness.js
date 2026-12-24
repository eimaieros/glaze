// A page to try glaze on, in a Chromium that draws WebGPU in software, and the
// means to compare what two screenshots show.

import assert from 'node:assert/strict';
import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../..', import.meta.url));
const TYPES = { '.js': 'text/javascript', '.html': 'text/html' };

/** The repository, and a blank page at /. */
export function serve() {
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname));
    const file = join(root, path);
    if (path === '/') return res.setHeader('content-type', 'text/html').end('<!doctype html><title>glaze</title>');
    if (path === '/photo.svg') return res.setHeader('content-type', 'image/svg+xml').end(SVG);
    if (!file.startsWith(root) || !existsSync(file) || !TYPES[extname(file)]) return res.writeHead(404).end();
    res.setHeader('content-type', TYPES[extname(file)]);
    createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, () => resolve(server)));
}

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300">
  <rect width="600" height="300" fill="#2b59c3"/><circle cx="300" cy="150" r="110" fill="none" stroke="#fff" stroke-width="12"/></svg>`;

export const launch = () => chromium.launch({
  executablePath: process.env.CHROME || undefined,
  args: [
    '--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader', '--ignore-gpu-blocklist',
    '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--disable-vulkan-surface',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  ],
});

/**
 * A page with `body` in it. Every <img data-photo="600x400"> gets a detailed
 * picture of that size before the page is handed over.
 */
export async function open(browser, origin, body, options = {}) {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 }, ...options });
  const said = [];
  page.on('console', (m) => said.push(m.text()));
  page.on('pageerror', (e) => said.push(`error: ${e.message}`));
  await page.goto(`${origin}/`);
  await page.setContent(`<!doctype html><style>*{box-sizing:border-box}body{margin:0;background:#fff;font:16px/1.4 sans-serif}img{display:block}</style>${body}`);
  await page.evaluate(async () => {
    window.photo = (width, height, seed = 1) => {
      const c = new OffscreenCanvas(width, height);
      const x = c.getContext('2d');
      const g = x.createLinearGradient(0, 0, width, height);
      g.addColorStop(0, '#f2542d'); g.addColorStop(0.5, '#2b59c3'); g.addColorStop(1, '#1b998b');
      x.fillStyle = g; x.fillRect(0, 0, width, height);
      let s = seed;
      const next = () => (s = (s * 48271) % 2147483647) / 2147483647;
      for (let i = 0; i < 400; i++) {
        x.fillStyle = `hsl(${next() * 360} 70% ${30 + next() * 50}% / .5)`;
        x.fillRect(next() * width, next() * height, 4 + next() * width / 12, 4 + next() * height / 12);
      }
      return c.convertToBlob().then((b) => URL.createObjectURL(b));
    };
    await Promise.all([...document.querySelectorAll('[data-photo]')].map(async (img, i) => {
      const url = await window.photo(...img.dataset.photo.split('x').map(Number), i + 1);
      img.removeAttribute('data-photo');
      if (img.loading === 'lazy') { img.dataset.src = url; return; }
      img.src = url;
      await img.decode();
    }));
    window.frames_ = (n) => new Promise((done) => { const f = () => (n-- ? requestAnimationFrame(f) : done(undefined)); f(); });
    const { glaze, EFFECTS, destroyAll } = await import('/src/index.js');
    Object.assign(window, { glaze, EFFECTS, destroyAll, push: null });
  });
  return Object.assign(page, { said });
}

/** Starts glaze in the page and waits until every element near the screen is ready. */
export async function start(page, target, options) {
  await page.evaluate(async ([target, options]) => {
    window.g?.destroy();
    window.g = glaze(target, { ...options, ...(options.held ? { velocity: () => window.push } : {}), held: undefined });
    for (let i = 0; i < 200 && !window.g.elements.some((l) => l.ready); i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 150));
  }, [target, options]);
}

/** Holds the effect open, or lets it go with null. */
export const push = (page, value) => page.evaluate(async (v) => { window.push = v; await window.frames_(v === null ? 60 : 4); }, value);

/**
 * How far apart two screenshots are inside a box, in 0..255: the mean, the share
 * of pixels off by more than 8, and where those are.
 */
export async function compare(page, a, b, box) {
  return page.evaluate(async ([a, b, box]) => {
    const [x, y] = await Promise.all([a, b].map(async (s) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob());
      const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d', { willReadFrequently: true });
      c.drawImage(bitmap, 0, 0);
      return c.getImageData(box?.x ?? 0, box?.y ?? 0, box?.width ?? bitmap.width, box?.height ?? bitmap.height).data;
    }));
    let sum = 0, off = 0, worst = 0;
    const wide = box?.width ?? innerWidth * devicePixelRatio;
    const at = [Infinity, Infinity, 0, 0];
    for (let i = 0; i < x.length; i += 4) {
      const d = Math.max(Math.abs(x[i] - y[i]), Math.abs(x[i + 1] - y[i + 1]), Math.abs(x[i + 2] - y[i + 2]));
      sum += d;
      if (d <= 8) continue;
      off++;
      worst = Math.max(worst, d);
      const [px, py] = [(i / 4) % wide, Math.floor(i / 4 / wide)];
      at.splice(0, 4, Math.min(at[0], px), Math.min(at[1], py), Math.max(at[2], px), Math.max(at[3], py));
    }
    const where = off ? `${off} pixels, by up to ${worst}, from ${at[0]},${at[1]} to ${at[2]},${at[3]}` : '';
    return { mean: +(sum / (x.length / 4)).toFixed(3), off: +(off / (x.length / 4)).toFixed(4), where };
  }, [a.toString('base64'), b.toString('base64'), box]);
}

/** Fails unless two screenshots show the same thing, and says where they don't. */
export async function same(page, a, b, what, box) {
  assert.equal((await compare(page, a, b, box)).where, '', what);
}
