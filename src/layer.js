import { fit } from './fit.js';

/** @typedef {import('./effects.js').Effect} Effect */

/** A 3x screen means nine times the pixels for a difference nobody sees. */
const MAX_RATIO = 2;
/** Pixels per second that count as full speed. */
const FULL_SPEED = 1800;
/** Room around text, for what sticks out of its box and for the effect to move it. */
const MARGIN = 32;

const SIDES = ['Top', 'Right', 'Bottom', 'Left'];
/** The canvas copies these, so it is clipped, turned and faded as the element is. */
const LOOK = ['transform', 'translate', 'rotate', 'scale', 'opacity', 'filter', 'mixBlendMode', 'clipPath'];
const SHAPE = [
  'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomRightRadius', 'borderBottomLeftRadius',
  ...SIDES.flatMap((side) => [`border${side}Width`, `padding${side}`]),
  'backgroundColor',
];
/**
 * What hides the element behind its canvas. Not `visibility` or `display`: it
 * has to stay clickable, and readable for a screen reader. An image keeps its
 * border and shadow, and only its picture moves away.
 * @type {Record<'image'|'other', Record<string, string>>}
 */
const VEIL = {
  image: { objectPosition: '-100000px 0', backgroundColor: 'transparent', backgroundImage: 'none' },
  other: { filter: 'opacity(0)' },
};

/** One element, and the canvas that covers it while its effect has something to show. */
export class Layer {
  /**
   * @param {HTMLElement} el
   * @param {string} name
   * @param {Effect} effect
   * @param {Record<string, number>} options
   */
  constructor(el, name, effect, options) {
    this.el = el;
    this.name = name;
    this.effect = effect;
    this.options = { ...effect.defaults, ...options };
    this.isImage = el.localName === 'img';
    this.usesPointer = /\bu\.(near|pointer)\b/.test(effect.wgsl);

    /** Its pixels are on the GPU. */
    this.ready = false;
    /** The canvas is on screen in the element's place. */
    this.shown = false;
    this.onScreen = false;
    /** An entrance only starts on an element that is still out of sight. */
    this.armed = false;
    this.busy = false;

    /** @type {DOMRect|null} */
    this.rect = null;
    this.velocity = [0, 0];
    this.progress = 0;
    this.entered = 0;
    this.pointer = [0.5, 0.5];
    this.near = 0;
    this.trailing = false;

    this.uniforms = new Float32Array(16);
    this.since = 0;
    /** Goes up with every load and unload, so an old load knows it is too late. */
    this.turn = 0;
    /** What the picture was made from. When it changes, the picture is out of date. */
    this.key = '';
    /** The file the browser wouldn't let us read. */
    this.refused = '';
    /** @type {(() => void)[]} */
    this.undo = [];
    /** @type {Animation|null} */
    this.veil = null;
    /** @type {HTMLCanvasElement|null} */
    this.canvas = null;
    /** @type {GPUCanvasContext|null} */
    this.context = null;
    /** @type {GPUTexture|null} */
    this.texture = null;
    /** @type {GPUBuffer|null} */
    this.buffer = null;
    /** @type {GPUBindGroup|null} */
    this.group = null;
    /** @type {GPURenderPipeline|null} */
    this.pipeline = null;
    /** @type {{ x: number, y: number, width: number, height: number }} what the effect covers, in canvas pixels */
    this.part = { x: 0, y: 0, width: 0, height: 0 };
    this.size = [0, 0];
    this.margin = 0;
    /** @type {{ inner: { width: number, height: number }, width: number, height: number, style: CSSStyleDeclaration }|null} */
    this.box = null;
  }

  /**
   * Copies the element to the GPU and puts a hidden canvas next to it. When
   * something is in the way it resolves false, and the element stays as it is.
   * @param {import('./gpu.js').Gpu} gpu
   * @returns {Promise<boolean>}
   */
  async load(gpu) {
    this.unload();
    const turn = this.turn;
    try {
      if (this.isImage) {
        const img = /** @type {HTMLImageElement} */ (this.el);
        // An image that hasn't arrived comes back here with its `load` event.
        if (!img.complete || !img.naturalWidth || img.currentSrc === this.refused) return false;
        await img.decode();
      }
      const pipeline = await gpu.pipeline(this.name, this.effect.wgsl);
      if (turn !== this.turn || !gpu.device || !this.#place()) return false;
      this.#surface(gpu);
      const drawn = this.isImage ? this.#photo(gpu) : await this.#print(gpu);
      if (turn !== this.turn) return false;
      this.pipeline = pipeline;
      this.ready = drawn;
      this.#rest();
    } catch (error) {
      if (turn !== this.turn) return false;
      if (/** @type {Error} */ (error).name === 'SecurityError') {
        this.refused = /** @type {HTMLImageElement} */ (this.el).currentSrc;
        console.warn(`[glaze] ${this.refused} is on another site without CORS, so it stays a plain image`);
      }
    }
    if (!this.ready) this.unload();
    return this.ready;
  }

  /** Gives the element back and lets go of everything, on the page and on the GPU. */
  unload() {
    this.turn++;
    this.give();
    this.ready = this.armed = this.busy = false;
    this.context?.unconfigure();
    this.canvas?.remove();
    this.texture?.destroy();
    this.buffer?.destroy();
    this.canvas = this.context = this.texture = this.buffer = this.group = null;
    for (const undo of this.undo.splice(0)) undo();
  }

  /** The element's box in CSS pixels, before any transform. */
  #box() {
    const s = getComputedStyle(this.el);
    const px = (/** @type {string} */ name) => parseFloat(/** @type {any} */ (s)[name]) || 0;
    const edge = (/** @type {string} */ a, /** @type {string} */ b) =>
      px(`border${a}Width`) + px(`border${b}Width`) + px(`padding${a}`) + px(`padding${b}`);
    const ex = edge('Left', 'Right');
    const ey = edge('Top', 'Bottom');
    const outer = s.boxSizing === 'border-box';
    const inner = { width: px('width') - (outer ? ex : 0), height: px('height') - (outer ? ey : 0) };
    return { style: s, inner, width: inner.width + ex, height: inner.height + ey };
  }

  /** @param {CSSStyleDeclaration} s @param {{ width: number, height: number }} box */
  #keyOf(s, box) {
    const own = this.isImage
      ? [/** @type {HTMLImageElement} */ (this.el).currentSrc, s.objectFit, s.objectPosition]
      : [s.color, s.font];
    return [box.width, box.height, ratio(), ...own].join();
  }

  /** Adds the canvas to the page, over the element and under everything else in there. */
  #place() {
    const { el } = this;
    const box = this.#box();
    let host = el.parentElement;
    while (host && (host.localName === 'picture' || getComputedStyle(host).display === 'contents')) host = host.parentElement;
    if (!host || !(box.width > 0 && box.height > 0)) return false;
    // A copy of it can't show these.
    if (!this.isImage && el.querySelector('img, video, canvas, iframe, object, embed, input, textarea, select')) return false;

    const margin = this.isImage ? 0 : MARGIN;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.inert = true;
    const z = Number.parseInt(box.style.zIndex, 10) || 0;
    canvas.style.cssText = `all:initial;position:${box.style.position === 'fixed' ? 'fixed' : 'absolute'};left:0;top:0;`
      + `box-sizing:border-box;width:${box.width + 2 * margin}px;height:${box.height + 2 * margin}px;`
      + `max-width:none;max-height:none;margin:0;border:0 solid transparent;overflow:clip;overflow-clip-margin:content-box;pointer-events:none;opacity:0;`
      + `z-index:${z > 0 ? z : Math.min(z, -1)}`;

    const holder = clipper(host);
    if (holder === false) return false;
    if (holder) this.undo.push(lend(holder, 'position', 'relative'));
    // Its own stacking order, so that z-index -1 is above the parent's background.
    if (lent.get(host)?.uses.isolation || getComputedStyle(host).isolation !== 'isolate') this.undo.push(lend(host, 'isolation', 'isolate'));
    if (!slip(canvas, host)) {
      for (const undo of this.undo.splice(0)) undo();
      return false;
    }
    this.canvas = canvas;
    this.margin = margin;
    this.key = this.#keyOf(box.style, box);
    this.box = box;
    return true;
  }

  /** @param {import('./gpu.js').Gpu} gpu */
  #surface(gpu) {
    const { canvas, box } = this;
    const device = gpu.device;
    if (!canvas || !box || !device) return;
    const { width, height } = this.isImage ? box.inner : { width: box.width + 2 * MARGIN, height: box.height + 2 * MARGIN };
    const k = Math.min(ratio(), device.limits.maxTextureDimension2D / Math.max(width, height));
    if (this.isImage) {
      canvas.width = Math.max(1, Math.round(width * k));
      canvas.height = Math.max(1, Math.round(height * k));
    } else {
      // A whole number of pixels, or the letters land between them and blur.
      canvas.width = Math.floor(width * k);
      canvas.height = Math.floor(height * k);
      this.size = [canvas.width / k, canvas.height / k];
      [canvas.style.width, canvas.style.height] = this.size.map((n) => `${n}px`);
    }
    this.context = canvas.getContext('webgpu');
    this.context?.configure({ device, format: gpu.format, colorSpace: gpu.colorSpace, alphaMode: 'premultiplied' });
  }

  /** @param {import('./gpu.js').Gpu} gpu @param {number} width @param {number} height @param {boolean} mirror */
  #bind(gpu, width, height, mirror) {
    const device = /** @type {GPUDevice} */ (gpu.device);
    this.texture = device.createTexture({
      size: [width, height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.buffer = device.createBuffer({ size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    // Past its edge a photo is mirrored, so a warp never runs out of picture.
    const beyond = mirror ? 'mirror-repeat' : 'clamp-to-edge';
    this.group = device.createBindGroup({
      layout: /** @type {GPUBindGroupLayout} */ (gpu.layout),
      entries: [
        { binding: 0, resource: { buffer: this.buffer } },
        { binding: 1, resource: device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: beyond, addressModeV: beyond }) },
        { binding: 2, resource: this.texture.createView() },
      ],
    });
    return device;
  }

  /**
   * The part of the photo that shows, at the size it shows. Throws for a photo
   * from another site without CORS: the browser won't let its pixels out.
   * @param {import('./gpu.js').Gpu} gpu
   */
  #photo(gpu) {
    const img = /** @type {HTMLImageElement} */ (this.el);
    const { canvas, box } = this;
    if (!canvas || !box) return false;
    const placed = fit({ width: img.naturalWidth, height: img.naturalHeight }, box.inner, box.style.objectFit, box.style.objectPosition);
    if (!placed) return false;
    const { whole, seen } = placed;
    const kx = canvas.width / box.inner.width;
    const ky = canvas.height / box.inner.height;
    const width = Math.max(1, Math.round(seen.width * kx));
    const height = Math.max(1, Math.round(seen.height * ky));
    this.part = {
      x: Math.min(Math.round(seen.x * kx), canvas.width - width),
      y: Math.min(Math.round(seen.y * ky), canvas.height - height),
      width, height,
    };
    this.size = [seen.width, seen.height];

    const copy = new OffscreenCanvas(width, height);
    const pen = copy.getContext('2d', { colorSpace: gpu.colorSpace });
    if (!pen) return false;
    // Scaled the way the page scales it, so nothing jumps when the canvas takes over.
    pen.imageSmoothingQuality = 'medium';
    pen.imageSmoothingEnabled = box.style.imageRendering !== 'pixelated';
    pen.drawImage(img, (whole.x - seen.x) * kx, (whole.y - seen.y) * ky, whole.width * kx, whole.height * ky);
    const device = this.#bind(gpu, width, height, true);
    device.queue.copyExternalImageToTexture(
      { source: copy },
      { texture: /** @type {GPUTexture} */ (this.texture), colorSpace: gpu.colorSpace, premultipliedAlpha: true },
      [width, height],
    );
    return true;
  }

  /**
   * Anything that isn't an image: the browser paints a copy of it into the
   * texture. That is HTML-in-Canvas, in Chrome and Edge since 157.
   * @param {import('./gpu.js').Gpu} gpu
   */
  async #print(gpu) {
    const { canvas, box } = this;
    if (!canvas || !box) return false;
    const copy = /** @type {HTMLElement} */ (this.el.cloneNode(true));
    freeze(this.el, copy);
    copy.setAttribute('drawable', '');
    copy.style.cssText += `;margin:0;position:static;box-sizing:border-box;width:${box.width}px;height:${box.height}px;`
      + 'transform:none;translate:none;rotate:none;scale:none;opacity:1;filter:none;mix-blend-mode:normal;clip-path:none';
    canvas.setAttribute('content', 'drawable');
    canvas.append(copy);
    try {
      await painted(canvas);
      if (this.canvas !== canvas || !gpu.device) return false;
      const { width, height } = canvas;
      this.part = { x: 0, y: 0, width, height };
      const device = this.#bind(gpu, width, height, false);
      /** @type {any} */ (device.queue).drawElementImageToTexture(
        { source: copy, sourceX: -MARGIN, sourceY: -MARGIN, sourceWidth: this.size[0], sourceHeight: this.size[1] },
        { texture: this.texture, colorSpace: gpu.colorSpace, premultipliedAlpha: true, size: { width, height } },
      );
      return true;
    } finally {
      copy.remove();
      canvas.removeAttribute('content');
    }
  }

  /**
   * Where the element is now, and how it got there.
   * @param {number} dt milliseconds since the last frame
   * @param {number|null} push the page's own velocity, if it gave one
   * @param {{ x: number, y: number }|null} pointer
   */
  look(dt, push, pointer) {
    const was = this.rect;
    const r = (this.rect = this.el.getBoundingClientRect());
    this.onScreen = r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
    this.progress = clamp((innerHeight - r.top) / (innerHeight + r.height || 1));
    this.entered = clamp((innerHeight - r.top) / (Math.min(r.height, innerHeight * 0.7) || 1));

    const perSecond = 1000 / dt / FULL_SPEED;
    const aim = push !== null ? [0, push] : was ? [(r.left - was.left) * perSecond, (r.top - was.top) * perSecond] : [0, 0];
    this.velocity = follow(this.velocity, aim, dt);

    const over = this.usesPointer && pointer !== null && pointer.x >= r.left && pointer.x < r.right && pointer.y >= r.top && pointer.y < r.bottom;
    const ease = 1 - 0.86 ** (dt / 16.667);
    if (over) {
      const at = [(pointer.x - r.left) / r.width, (pointer.y - r.top) / r.height];
      this.pointer = this.near === 0 ? at : this.pointer.map((p, i) => p + (at[i] - p) * ease);
      this.trailing = Math.hypot(at[0] - this.pointer[0], at[1] - this.pointer[1]) > 0.001;
    } else {
      this.trailing = false;
    }
    this.near += ((over ? 1 : 0) - this.near) * ease;
    if (Math.abs((over ? 1 : 0) - this.near) < 0.004) this.near = over ? 1 : 0;

    const moving = this.velocity[0] !== 0 || this.velocity[1] !== 0;
    const fading = this.near !== 0 && this.near !== 1;
    this.busy = this.ready && (moving || fading || this.trailing || (this.onScreen && !this.effect.still));
  }

  /** Is there something to see that the element itself isn't showing? */
  wanted() {
    if (!this.ready) return false;
    const state = { speed: Math.hypot(this.velocity[0], this.velocity[1]), progress: this.progress, entered: this.entered, near: this.near };
    const still = this.effect.still?.(state) ?? false;
    if (!this.effect.entrance) return this.onScreen && !still;
    if (!this.onScreen) this.armed = true;
    return this.armed && !still;
  }

  /** The picture was made for another size, file or colour. */
  outdated() {
    const box = this.#box();
    return this.key !== this.#keyOf(box.style, box);
  }

  /** Dresses the canvas as the element is dressed right now. */
  dress() {
    const { canvas, el, margin } = this;
    if (!canvas) return;
    const s = /** @type {any} */ (getComputedStyle(el));
    const c = /** @type {any} */ (canvas.style);
    const wear = (/** @type {string} */ name, /** @type {string} */ value) => { if (c[name] !== value) c[name] = value; };
    const veil = this.shown ? VEIL[this.isImage ? 'image' : 'other'] : {};
    for (const name of this.isImage ? [...LOOK, ...SHAPE] : LOOK) if (!(name in veil)) wear(name, s[name]);
    const [x, y] = s.transformOrigin.split(' ').map(parseFloat);
    wear('transformOrigin', `${x + margin}px ${y + margin}px`);
  }

  /** Moves the canvas over the element. Both turn and scale alike, so their middles meet. */
  align() {
    const { canvas, el, rect, box, margin } = this;
    if (!canvas || !rect || !box) return;
    const c = canvas.getBoundingClientRect();
    const [ex, ey] = this.isImage ? [0, 0] : [this.size[0] / 2 - margin - box.width / 2, this.size[1] / 2 - margin - box.height / 2];
    let dx = rect.left + rect.width / 2 - c.left - c.width / 2 + ex;
    let dy = rect.top + rect.height / 2 - c.top - c.height / 2 + ey;
    // Under a scaled or turned ancestor the screen's pixels aren't the page's.
    if (el.offsetParent && el.offsetParent === canvas.offsetParent) {
      const ox = el.offsetLeft - margin - canvas.offsetLeft;
      const oy = el.offsetTop - margin - canvas.offsetTop;
      if (Math.abs(ox - dx) > 1 || Math.abs(oy - dy) > 1) [dx, dy] = [ox, oy];
    }
    if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return;
    canvas.style.left = `${parseFloat(canvas.style.left) + dx}px`;
    canvas.style.top = `${parseFloat(canvas.style.top) + dy}px`;
  }

  /**
   * Out of the picture. Only transparent, it would still be a layer of its own,
   * and the browser draws text above one of those with softer edges.
   */
  #rest() {
    if (this.canvas) this.canvas.style.visibility = 'hidden';
  }

  /** Puts the canvas in the element's place. @param {number} now */
  take(now) {
    if (this.shown || !this.canvas) return;
    this.shown = true;
    this.canvas.style.visibility = 'visible';
    this.since = now;
    this.uniforms.fill(NaN); // so the first picture is always drawn
    // A paused animation and not `style`, which belongs to the page and might
    // have a transition on it.
    const veil = VEIL[this.isImage ? 'image' : 'other'];
    this.veil = this.el.animate([veil, veil], { duration: 1, fill: 'both' });
    this.veil.pause();
  }

  /** Gives the element its place back. */
  give() {
    if (!this.shown) return;
    this.shown = false;
    this.veil?.cancel();
    this.veil = null;
    this.#rest();
  }

  /**
   * @param {GPUDevice} device
   * @param {GPUCommandEncoder} encoder
   * @param {number} now
   * @param {number} scale 1, or less to go easy on a slow device
   */
  draw(device, encoder, now, scale) {
    const { context, buffer, pipeline, group, part, options, effect } = this;
    if (!context || !buffer || !pipeline || !group) return false;
    const u = new Float32Array(16);
    u.set([...this.size, ...this.velocity, ...this.pointer, this.near, this.progress, (options.strength ?? 0) * scale, (now - this.since) / 1000, this.entered]);
    (effect.extras ?? []).slice(0, 4).forEach((name, i) => { u[12 + i] = options[name] ?? 0; });
    // A canvas keeps its last picture, so the same picture isn't drawn twice.
    if (effect.still && u.every((n, i) => i === 9 || n === this.uniforms[i])) return false;
    this.uniforms = u;

    device.queue.writeBuffer(buffer, 0, u);
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0] }],
    });
    pass.setViewport(part.x, part.y, part.width, part.height, 0, 1);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.draw(4);
    pass.end();
    return true;
  }
}

/**
 * Up at once, down slowly. One notch of a mouse wheel moves the page in a
 * single frame, and smoothing both ways would iron it out. Per second and not
 * per frame, so a 144 Hz screen shows the same effect as a 60 Hz one.
 * @param {number[]} v @param {number[]} aim @param {number} dt
 */
export function follow(v, aim, dt) {
  const speed = Math.hypot(aim[0], aim[1]);
  const to = speed > 1 ? aim.map((n) => n / speed) : aim;
  if (Math.min(speed, 1) > Math.hypot(v[0], v[1])) return to;
  const keep = 0.9 ** (dt / 16.667);
  const next = v.map((n, i) => n * keep + to[i] * (1 - keep));
  return speed === 0 && Math.hypot(next[0], next[1]) < 0.003 ? [0, 0] : next;
}

const clamp = (/** @type {number} */ n) => Math.min(1, Math.max(0, n));
const ratio = () => Math.min(globalThis.devicePixelRatio || 1, MAX_RATIO);

/** What glaze changes on an image's ancestors, for as long as one layer or more need it. */
const lent = /** @type {WeakMap<HTMLElement, { was: string|null, now: string|null, uses: Record<string, number> }>} */ (new WeakMap());

/** @param {HTMLElement} node @param {'position'|'isolation'} name @param {string} value */
function lend(node, name, value) {
  const all = lent.get(node) ?? { was: node.getAttribute('style'), now: null, uses: {} };
  lent.set(node, all);
  if (!all.uses[name]) {
    all.uses[name] = 0;
    node.style[name] = value;
    all.now = node.getAttribute('style');
  }
  all.uses[name]++;
  return () => {
    if (--all.uses[name]) return;
    const untouched = node.getAttribute('style') === all.now;
    node.style[name] = '';
    all.now = node.getAttribute('style');
    if (all.uses.position || all.uses.isolation) return;
    lent.delete(node);
    // Back to the text it had, unless the page has changed it since.
    if (untouched && all.was !== null) node.setAttribute('style', all.was);
    else if (!node.getAttribute('style')) node.removeAttribute('style');
  };
}

/**
 * An ancestor that scrolls or clips only does it to an absolute child if it is
 * positioned. Returns the one that has to become so, null if none has to, and
 * false if that would move something else inside it.
 * @param {HTMLElement} host
 */
function clipper(host) {
  for (let node = /** @type {HTMLElement|null} */ (host); node && node !== document.body; node = node.parentElement) {
    if (lent.get(node)?.uses.position) return node;
    const s = getComputedStyle(node);
    if (s.position !== 'static' || s.transform !== 'none' || s.filter !== 'none' || s.perspective !== 'none') return null;
    if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
    for (const child of node.querySelectorAll('*')) {
      const holder = /** @type {HTMLElement} */ (child).offsetParent;
      if (getComputedStyle(child).position === 'absolute' && !(holder && node.contains(holder))) return false;
    }
    return node;
  }
  return null;
}

/**
 * Adds the canvas where it moves nothing. `:last-child` and its like can see
 * it, so if anything shifts it tries the other end, and then gives up.
 * @param {HTMLCanvasElement} canvas
 * @param {HTMLElement} host
 */
function slip(canvas, host) {
  /** @type {Element[]} */
  const others = [...host.children];
  for (let node = /** @type {Element|null} */ (host); node; node = node.parentElement) {
    others.push(node, ...(node.nextElementSibling ? [node.nextElementSibling] : []));
  }
  const outline = () => others.map((node) => { const r = node.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }).join();
  const before = outline();
  host.append(canvas);
  if (outline() === before) return true;
  host.prepend(canvas);
  if (outline() === before) return true;
  canvas.remove();
  return false;
}

/** Writes the styles a copy would lose, away from the selectors that gave them. @param {Element} from @param {Element} to */
function freeze(from, to) {
  const s = getComputedStyle(from);
  let css = '';
  for (const name of s) css += `${name}:${s.getPropertyValue(name)};`;
  to.removeAttribute('id');
  to.setAttribute('style', `${css}animation:none;transition:none`);
  [...from.children].forEach((child, i) => freeze(child, to.children[i]));
}

/** The next time the browser has painted what is inside the canvas. @param {any} canvas */
function painted(canvas) {
  return new Promise((resolve, reject) => {
    const late = setTimeout(() => reject(new Error('not painted')), 2000);
    canvas.addEventListener('paint', () => { clearTimeout(late); resolve(undefined); }, { once: true });
    canvas.requestPaint();
  });
}
