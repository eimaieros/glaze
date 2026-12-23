// glaze on real pages, with real pixels: Chromium draws WebGPU in software.
//
//   npx playwright install --only-shell chromium && npm run test:browser

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { compare, launch, open, push, serve, start } from './harness.js';

let server, browser, origin;
before(async () => {
  server = await serve();
  origin = `http://localhost:${server.address().port}`;
  browser = await launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

/** Opens a page for one test and closes it afterwards. */
const on = (body, run, options) => async () => {
  const page = await open(browser, origin, body, options);
  try { await run(page); } finally { await page.close(); }
};
const html = (page) => page.evaluate(() => document.body.innerHTML);
const layers = (page) => page.evaluate(() => window.g.elements.map(({ ready, shown }) => ({ ready, shown })));
const TALL = '<div style="height:1500px"></div>';

describe('with no strength, the canvas looks like the element it covers', () => {
  const photo = (css, size = '900x600') => `<img data-photo="${size}" style="${css}">`;
  const layouts = {
    'object-fit: cover': photo('width:300px;height:300px;object-fit:cover', '1200x800'),
    'object-position': photo('width:300px;height:300px;object-fit:cover;object-position:right 20px top', '1200x800'),
    'object-fit: contain, with a background': photo('width:300px;height:300px;object-fit:contain;background:#ccc'),
    'object-fit: none': photo('width:300px;height:300px;object-fit:none'),
    'an enlarged image': photo('width:500px', '200x140'),
    'border, padding, corners and shadow': photo('width:300px;border:6px solid #123;padding:10px;background:#fd0;border-radius:40px 10px;box-shadow:0 10px 30px #0008'),
    'sizes that are not whole pixels': `<div style="padding:10.3px 7.7px">${photo('width:301.4px;height:200.6px')}</div>`,
    'turned, scaled, faded and filtered': photo('width:300px;margin:60px;transform:rotate(12deg) scale(1.1);opacity:.7;filter:sepia(.6)'),
    'inside something scaled': `<div style="transform:scale(.8);transform-origin:0 0">${photo('width:300px;margin:20px')}</div>`,
    'an SVG file': '<img src="/photo.svg" style="width:500px">',
    'clipped by a parent that is not positioned': `<div style="overflow:hidden;border-radius:30px;width:300px">${photo('width:400px;margin:-20px')}</div>`,
    'under text that is not positioned': `<div style="display:grid;width:300px;background:#eee">${photo('grid-area:1/1;width:100%')}<p style="grid-area:1/1;background:#fff;margin:20px">Text</p></div>`,
    'under a caption that comes first': `<figure style="position:relative;margin:0;width:300px"><figcaption style="position:absolute;inset:20px;background:#fff">Text</figcaption>${photo('width:100%')}</figure>`,
    'behind a heading': `<section style="position:relative;height:300px;background:#222">${photo('position:absolute;inset:0;width:100%;height:100%;object-fit:cover')}<h1 style="position:relative;background:#fff;margin:80px">Text</h1></section>`,
    'where :last-child has a style of its own': `<style>div>*{margin:0 0 30px}div>:last-child{margin-bottom:0}</style><div style="width:300px"><p>Before</p>${photo('width:300px')}</div><p>After</p>`,
    'a heading': '<style>section>h1{color:#123;font:700 64px/1.05 Georgia,serif;margin:30px 0}section>h1>em{color:#c03}</style><section style="padding:20px"><h1 data-target>Text with <em>colour</em> and <a href="#x">a link</a></h1><p>After</p></section>',
    'a card': '<div style="padding:30px;background:#eee"><article data-target style="background:#fff;border-radius:20px;padding:20px;box-shadow:0 8px 20px #0005;width:320px"><h2>A card</h2><p>With a paragraph that wraps, and</p><ul><li>a list</ul></article></div>',
  };
  for (const [name, body] of Object.entries(layouts)) {
    for (const deviceScaleFactor of [1, 2]) {
      test(`${name}, at ${deviceScaleFactor}x`, on(body, async (page) => {
        const was = await html(page);
        const before = await page.screenshot();
        await start(page, 'img, [data-target]', { strength: 0, held: true });
        assert.deepEqual(await layers(page), [{ ready: true, shown: false }]);
        assert.equal((await compare(page, before, await page.screenshot())).off, 0, 'nothing may change while it waits');

        await push(page, 1);
        assert.deepEqual(await layers(page), [{ ready: true, shown: true }]);
        const drawn = await compare(page, before, await page.screenshot());
        assert.ok(drawn.mean < 0.6 && drawn.off < 0.015, JSON.stringify(drawn));

        await page.evaluate(() => window.g.destroy());
        assert.equal((await compare(page, before, await page.screenshot())).off, 0);
        assert.equal(await html(page), was, 'and not one attribute is left behind');
      }, { deviceScaleFactor }));
    }
  }
});

describe('the effect', () => {
  const card = `<figure style="position:relative;margin:40px;width:300px"><img alt="A field" data-photo="900x600" style="width:300px"><figcaption style="position:absolute;left:10px;top:10px;color:#fff;font-size:30px">Text</figcaption></figure><h1 style="margin:40px;width:300px">Heading</h1>${TALL}`;
  const image = { x: 40, y: 40, width: 300, height: 200 };

  test('changes the image and nothing around it', on(card, async (page) => {
    const before = await page.screenshot();
    await start(page, 'img', { effect: 'displace', strength: 1, held: true });
    await push(page, 1);
    const during = await page.screenshot();
    assert.ok((await compare(page, before, during, image)).off > 0.2);
    assert.equal((await compare(page, before, during, { x: 0, y: 241, width: 800, height: 359 })).off, 0);
    assert.equal((await compare(page, before, during, { x: 341, y: 0, width: 459, height: 600 })).off, 0);
    await push(page, null);
    assert.equal((await compare(page, before, await page.screenshot())).off, 0, 'and lets go of it when it stops');
  }));

  test('follows a real scroll, and never leaves a hole', on(`<div style="height:300px"></div><img data-photo="20x20" style="width:400px;height:400px;filter:brightness(0)">${TALL}`, async (page) => {
    await start(page, 'img', { effect: 'displace', strength: 1 });
    const cdp = await page.context().newCDPSession(page);
    const frames = [];
    cdp.on('Page.screencastFrame', ({ data, sessionId }) => { frames.push(data); cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {}); });
    await cdp.send('Page.startScreencast', { format: 'png' });
    let seen = false;
    await page.mouse.move(600, 300);
    for (let i = 0; i < 6; i++) {
      await page.mouse.wheel(0, i < 3 ? 60 : -60);
      await page.waitForTimeout(90);
      seen ||= (await layers(page))[0].shown;
    }
    await page.waitForTimeout(1200);
    await cdp.send('Page.stopScreencast');
    assert.ok(seen, 'the canvas took over while it scrolled');
    assert.equal((await layers(page))[0].shown, false, 'and gave the image back when it stopped');
    const dark = await page.evaluate((all) => Promise.all(all.map(async (data) => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const c = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d');
      c.drawImage(bitmap, 0, 0);
      const px = c.getImageData(0, 0, bitmap.width, bitmap.height).data;
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (px[i] < 128) n++;
      return n / (px.length / 4);
    })), frames);
    assert.ok(frames.length > 5, `${frames.length} frames`);
    assert.ok(Math.min(...dark) > 0.22, `the emptiest frame is ${Math.min(...dark)} dark`);
  }));

  test('works on text, which stays text', on(card, async (page) => {
    const before = await page.screenshot();
    await start(page, 'h1', { effect: 'rgb', strength: 1, held: true });
    await push(page, 1);
    assert.ok((await compare(page, before, await page.screenshot(), { x: 40, y: 270, width: 200, height: 60 })).off > 0.05);
    assert.equal(await page.getByRole('heading', { name: 'Heading' }).count(), 1);
    assert.equal(await page.evaluate(() => document.elementFromPoint(60, 300).localName), 'h1');

    const after = await page.evaluate(async () => {
      document.querySelector('h1').textContent = 'Changed';
      await window.frames_(1);
      return window.g.elements[0].shown;
    });
    assert.equal(after, false, 'the old words are gone at once');
    await page.waitForFunction(() => window.g.elements[0].shown);
  }));

  test('leaves the image clickable, and its description readable', on(card, async (page) => {
    await start(page, 'img', { held: true });
    await push(page, 1);
    assert.equal(await page.evaluate(() => document.elementFromPoint(200, 180).localName), 'img');
    assert.equal(await page.getByRole('img', { name: 'A field' }).count(), 1);
  }));

  test('bulge follows the pointer, and stops when it leaves', on(card, async (page) => {
    await start(page, 'img', { effect: 'bulge' });
    const before = await page.screenshot();
    await page.mouse.move(180, 150);
    await page.waitForTimeout(400);
    assert.equal((await layers(page))[0].shown, true);
    assert.ok((await compare(page, before, await page.screenshot(), image)).off > 0.05);
    await page.mouse.move(700, 500);
    await page.waitForFunction(() => !window.g.elements[0].shown);
    assert.equal((await compare(page, before, await page.screenshot())).off, 0);
  }));

  test('reveal ends with the whole image, even the last one on the page', on(`<div style="height:1400px"></div><img data-photo="300x200">`, async (page) => {
    await page.evaluate(() => scrollTo(0, 700));
    await start(page, 'img', { effect: 'reveal' });
    await page.waitForFunction(() => window.g.elements[0].shown);
    await page.evaluate(() => scrollTo(0, 940));
    await page.waitForTimeout(100);
    assert.equal((await layers(page))[0].shown, true, 'most of it in, and still torn');
    await page.evaluate(() => scrollTo(0, 9999));
    await page.waitForFunction(() => !window.g.elements[0].shown);
  }));

  test('reveal leaves alone what has already been seen', on(`<div style="height:400px"></div><img data-photo="300x300">${TALL}`, async (page) => {
    await start(page, 'img', { effect: 'reveal' });
    assert.deepEqual(await layers(page), [{ ready: true, shown: false }]);
  }));
});

describe('when something is in the way, the page keeps its images', () => {
  const two = '<img id="a" data-photo="300x200"><img id="b" data-photo="300x200">';

  test('an image from another site without CORS stays plain, and the others do not mind', on(two, async (page) => {
    const other = await serve();
    try {
      await page.evaluate(async (src) => { const b = document.querySelector('#b'); b.src = src; await b.decode(); }, `http://127.0.0.1:${other.address().port}/photo.svg`);
      await start(page, 'img', { held: true });
      await push(page, 1);
      assert.deepEqual(await layers(page), [{ ready: true, shown: true }, { ready: false, shown: false }]);
      assert.ok(page.said.some((line) => /photo\.svg is on another site without CORS/.test(line)));
      assert.equal(await page.evaluate(() => document.querySelector('#b').getAnimations().length), 0);
    } finally { other.close(); }
  }));

  test('a shader that does not compile says which line', on(two, async (page) => {
    await page.evaluate(() => { window.EFFECTS.mine = { defaults: { strength: 1 }, wgsl: '@fragment fn fs(@location(0) uv : vec2f) -> @location(0) vec4f {\n  return pick(uvv);\n}' }; });
    const was = await html(page);
    await start(page, 'img', { effect: 'mine' });
    assert.equal(await page.evaluate(() => window.g.active), false);
    assert.equal(await html(page), was);
    assert.equal(page.said.filter((line) => /\[glaze\] effect "mine", line 2: .*uvv/.test(line)).length, 1);
  }));

  test('if the browser takes the GPU away, the images come back, and then the effect', on(two, async (page) => {
    await page.evaluate(() => {
      const real = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = async function (...args) {
        const device = await real.apply(this, args);
        const lost = new Promise((resolve) => { window.lose = () => { device.destroy(); resolve({ reason: 'unknown', message: '' }); }; });
        Object.defineProperty(device, 'lost', { value: lost });
        return device;
      };
    });
    const before = await page.screenshot();
    await start(page, 'img', { strength: 1, held: true });
    await push(page, 1);
    assert.ok((await layers(page)).every((l) => l.shown));
    assert.deepEqual(await page.evaluate(async () => {
      window.lose();
      await new Promise((r) => setTimeout(r));
      return window.g.elements.map((l) => l.shown);
    }), [false, false]);
    await push(page, null);
    await page.waitForFunction(() => window.g.elements.every((l) => l.ready && !l.shown));
    assert.equal((await compare(page, before, await page.screenshot())).off, 0);
    await push(page, 1);
    assert.ok((await layers(page)).every((l) => l.shown));
  }));

  test('reduced motion, before or during', on(two, async (page) => {
    const was = await html(page);
    await start(page, 'img', { held: true });
    await push(page, 1);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(() => window.g.elements.length === 0);
    assert.equal(await html(page), was);
    await page.evaluate(() => { window.h = window.glaze('img'); });
    assert.equal(await page.evaluate(() => window.h.elements.length), 0);
  }));

  test('a slow device: less of it, then none', on(two, async (page) => {
    await page.evaluate(() => { window.fb = { tier: 'full' }; });
    const before = await page.screenshot();
    await page.evaluate(() => { window.g = window.glaze('img', { strength: 1, budget: window.fb, velocity: () => 1 }); });
    await page.waitForFunction(() => window.g.elements.every((l) => l.shown));
    const much = await compare(page, before, await page.screenshot());
    await page.evaluate(async () => { window.fb.tier = 'reduced'; await window.frames_(3); });
    const less = await compare(page, before, await page.screenshot());
    assert.ok(less.mean < much.mean * 0.85 && less.mean > 0, `${much.mean} then ${less.mean}`);
    await page.evaluate(async () => { window.fb.tier = 'minimal'; await window.frames_(3); });
    assert.equal((await compare(page, before, await page.screenshot())).off, 0);
  }));

  test('paper gets the images themselves', on(two, async (page) => {
    await start(page, 'img', { held: true });
    await push(page, 1);
    await page.evaluate(() => addEventListener('beforeprint', () => { window.printed = window.g.elements.map((l) => l.shown); }));
    await page.pdf();
    assert.deepEqual(await page.evaluate(() => window.printed), [false, false]);
    await page.waitForFunction(() => window.g.elements.every((l) => l.shown));
  }));
});

test("the README's own effect works as written", on(`<img data-photo="300x200">${TALL}`, async (page) => {
  const readme = await readFile(new URL('../../README.md', import.meta.url), 'utf8');
  const [, code] = readme.match(/EFFECTS\.wave = (\{[\s\S]*?\n\});/);
  await page.evaluate((code) => { window.EFFECTS.wave = (0, eval)(`(${code})`); }, code);
  const before = await page.screenshot();
  await start(page, 'img', { effect: 'wave', count: 20, held: true });
  await push(page, 1);
  assert.ok((await compare(page, before, await page.screenshot(), { x: 0, y: 0, width: 300, height: 200 })).off > 0.05);
  await push(page, null);
  assert.equal((await layers(page))[0].shown, false);
}));

describe('on a long page', () => {
  test('images that load late get it too, and far ones hold no memory', on(`<img id="a" data-photo="300x200" loading="lazy">${TALL}<img id="b" data-photo="300x200">`, async (page) => {
    await start(page, 'img', {});
    assert.deepEqual((await layers(page)).map((l) => l.ready), [false, false]);
    await page.evaluate(() => { const a = document.querySelector('#a'); a.src = a.dataset.src; });
    await page.waitForFunction(() => window.g.elements[0].ready);
    assert.equal(await page.evaluate(() => document.querySelectorAll('canvas').length), 1);
    await page.evaluate(() => scrollTo(0, 9999));
    await page.waitForFunction(() => window.g.elements[1].ready && !window.g.elements[0].ready);
    assert.equal(await page.evaluate(() => document.querySelectorAll('canvas').length), 1);
  }));

  test('a new size or a new file means a new picture', on('<img data-photo="600x400" style="width:300px">', async (page) => {
    await start(page, 'img', { strength: 0, held: true });
    await page.evaluate(async () => {
      const img = document.querySelector('img');
      img.style.width = '500px';
      img.src = await window.photo(600, 400, 77);
      await img.decode();
      await new Promise((r) => setTimeout(r, 200));
    });
    const before = await page.screenshot();
    await push(page, 1);
    await page.waitForFunction(() => window.g.elements[0].shown);
    await page.waitForTimeout(100);
    const drawn = await compare(page, before, await page.screenshot());
    assert.ok(drawn.mean < 0.6 && drawn.off < 0.015, JSON.stringify(drawn));
  }));

  test('a list that scrolls inside the page counts as scrolling', on(`<div id="list" style="overflow:auto;height:300px;width:400px"><div style="height:200px"></div><img data-photo="300x200">${TALL}</div>`, async (page) => {
    await start(page, 'img', { strength: 1 });
    await page.mouse.move(200, 150);
    await page.mouse.wheel(0, 100);
    await page.waitForFunction(() => window.g.elements[0].shown);
    const outside = await page.evaluate(() => document.querySelector('canvas').getBoundingClientRect().bottom > 300);
    if (outside) assert.equal((await compare(page, await page.screenshot(), await page.screenshot(), { x: 0, y: 301, width: 800, height: 200 })).off, 0);
    await page.waitForFunction(() => !window.g.elements[0].shown);
  }));

  test('two calls on one image: the last one counts, and two images can share a parent', on('<div><img id="a" data-photo="300x200"><img id="b" data-photo="300x200"></div>', async (page) => {
    const was = await html(page);
    await page.evaluate(() => { window.first = window.glaze('#a', { effect: 'rgb' }); });
    await page.waitForFunction(() => window.first.active);
    await start(page, 'img', {});
    await page.waitForFunction(() => window.g.elements.every((l) => l.ready));
    assert.equal(await page.evaluate(() => window.first.active), false);
    assert.equal(await page.evaluate(() => document.querySelectorAll('canvas').length), 2);
    await page.evaluate(() => { window.first.destroy(); window.g.elements[0].unload(); });
    assert.equal(await page.evaluate(() => document.querySelector('div').style.isolation), 'isolate', 'the other image still needs it');
    await page.evaluate(() => window.destroyAll());
    assert.equal(await html(page), was);
  }));
});
