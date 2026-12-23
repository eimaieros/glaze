# glaze

WebGPU effects on the images and text a page already has. The canvas is only there while something moves. The rest of the time it is your page.

[![CI](https://github.com/eimaieros/glaze/actions/workflows/ci.yml/badge.svg)](https://github.com/eimaieros/glaze/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[![Three pictures, warped, split into colours and magnified under the pointer](.github/preview.webp)](https://rodrigofigueiredo.dev/glaze/)

```js
import { glaze } from 'glaze';

glaze('figure img', { effect: 'displace' });
```

[**Try it →**](https://rodrigofigueiredo.dev/glaze/) No dependencies, under 9 KB gzipped, TypeScript types included.

## How it works

glaze copies each element near the screen to a texture, at the size it shows, and puts a hidden canvas next to it. While the effect has something to show, the canvas takes the element's place. When it stops, the element comes back. The tests compare the two pixel by pixel, so you shouldn't see the change.

That leaves the page as it was:

- `object-fit`, borders, round corners, transforms, opacity and filters look the same, and captions stay on top.
- Images can be clicked and saved, links work, and screen readers read what they always did.
- Nothing is drawn while nothing moves, and images more than a screen away hold no GPU memory.
- An element that can't have the effect stays as it is: no WebGPU, reduced motion, a photo from another site without CORS, a shader that doesn't compile.
- If the browser takes the GPU away, the images come back, and glaze asks for it again.

One GPU device draws every canvas. A WebGL page has to put everything on one big canvas, because browsers only allow a few contexts. WebGPU has no such limit, and a canvas in the image's own place scrolls, clips and stacks like the image.

## Install

```bash
npm install github:eimaieros/glaze#v0.2.0
```

Or copy `src/`: it is plain ES modules. (`glaze` on npm is someone else's package.)

## Effects

| | follows | its own options |
|---|---|---|
| `displace` | movement | `scale: 6`, how fine the ripples are |
| `rgb` | movement | |
| `bulge` | the pointer | |
| `reveal` | how much of the element has come in | |

They all take `strength`, from 0 to 1.

Movement is the element's own, across the screen and in any direction. Page scrolling, lists that scroll, sideways galleries and smooth-scroll libraries all count, with nothing to set up.

`displace` and `rgb` move pixels around, so they need detail to move. On a soft gradient there is little to see.

### Text

```js
glaze('h1', { effect: 'displace' });
```

Text uses [HTML-in-Canvas](https://github.com/WICG/html-in-canvas), in Chrome and Edge from version 157. Other browsers leave it alone. It works on any block-level element without images, videos or form fields inside.

## API

```js
const g = glaze(target, options);

g.active;     // is any of them ready?
g.elements;   // one entry per element, with `el`, `ready` and `shown`
g.destroy();  // puts everything back
```

`target` is a selector, an element or a list of them. `destroyAll()` undoes every call and lets go of the GPU.

| option | default | |
|---|---|---|
| `effect` | `'displace'` | |
| `strength` | per effect | 0 to 1 |
| `respectReducedMotion` | `true` | turning reduced motion on while the page is open ends the effect too |
| `budget` | | a [framebudget](https://github.com/eimaieros/framebudget) instance: `reduced` weakens the effect, `minimal` leaves the images alone |
| `velocity` | | a function returning -1 to 1, used instead of the element's movement; `null` hands it back |

A misspelt effect or a wrong number throws on every machine, not only on those with a GPU.

## Your own effect

One WGSL function, added to `EFFECTS`:

```js
import { EFFECTS, glaze } from 'glaze';

EFFECTS.wave = {
  defaults: { strength: 0.5, count: 12 },
  extras: ['count'],                      // → u.opts.x
  still: ({ speed }) => speed === 0,      // when it looks like the element itself
  wgsl: `
@fragment fn fs(@location(0) uv : vec2f) -> @location(0) vec4f {
  let lift = sin(uv.x * u.opts.x) * u.velocity.y * u.strength * 0.1;
  return pick(uv + vec2f(0.0, lift));
}`,
};

glaze('img', { effect: 'wave', count: 20 });
```

`still` says when glaze can stop drawing and show the element. Leave it out and the effect is drawn on every frame. If the shader doesn't compile, the console gives the line, counted from the start of your string.

| in the shader | |
|---|---|
| `pick(uv)` | the element's colour, premultiplied; past the edge a photo is mirrored and text is empty |
| `u.velocity` | how fast it crosses the screen, -1 to 1 each way |
| `u.entered` | 0 to 1, how much of it has come in |
| `u.progress` | 0 as it comes in at the bottom, 1 as it leaves at the top |
| `u.pointer`, `u.near` | where the pointer is on it, and 0 to 1 for whether it is |
| `u.size` | in CSS pixels |
| `u.time` | seconds since the canvas took over |
| `u.strength`, `u.opts` | the options |
| `noise(p)`, `fbm(p)` | value noise, one and four octaves |

## What it adds to the page

- One `<canvas aria-hidden="true">` in the parent of each element near the screen. If adding it moves anything, because of a `:last-child` rule for example, the element goes without the effect.
- `isolation: isolate` on that parent, and `position: relative` on an ancestor that clips or scrolls without being positioned.

`destroy()` takes all of it away. An animated GIF shows its first frame while it moves.

## Tests

```bash
npm test                                          # the arithmetic, in Node
npx playwright install --only-shell chromium
npm run test:browser                              # real pages, real pixels
```

The browser tests run in Chromium with a software GPU. Safari and Firefox have WebGPU too, but not on the machines CI runs on, so there glaze relies on the specification.

## License

[MIT](LICENSE)
