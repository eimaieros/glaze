import { Gpu } from './gpu.js';

/** @typedef {import('./layer.js').Layer} Layer */

/** What all the calls to glaze() on a page share: the GPU, the listeners and one frame loop. */
export class Page {
  constructor() {
    this.gpu = this.#gpu();
    /** @type {Map<Element, Layer>} */
    this.layers = new Map();
    /** Less than a screen away from being seen. Only these hold GPU memory. @type {Set<Layer>} */
    this.near = new Set();
    /** @type {{ tier?: string }|null} */
    this.budget = null;
    /** @type {(() => number|null|undefined)|null} */
    this.push = null;
    /** @type {{ x: number, y: number }|null} */
    this.pointer = null;
    this.printing = false;
    this.lost = -Infinity;
    this.raf = 0;
    this.last = 0;
    this.awakeUntil = 0;
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    this.soon = undefined;

    // A screen ahead. `scrollMargin` also counts inside lists that scroll; the two together would add up.
    const ahead = 'scrollMargin' in IntersectionObserver.prototype ? 'scrollMargin' : 'rootMargin';
    this.eyes = new IntersectionObserver((entries) => this.#seen(entries), { [ahead]: '100%' });
    this.edits = new MutationObserver((records) => this.#edited(records));

    const on = (/** @type {EventTarget} */ target, /** @type {string} */ type, /** @type {(e: any) => void} */ fn) =>
      target.addEventListener(type, fn, { capture: true, passive: true, signal: this.stop.signal });
    this.stop = new AbortController();
    // Capturing, so that a list scrolling inside the page counts too.
    on(document, 'scroll', this.wake);
    // Images that load late, and images that change file.
    on(document, 'load', (e) => { const layer = this.layers.get(e.target); if (layer && this.near.has(layer)) this.load(layer); });
    on(window, 'resize', this.#refreshSoon);
    const point = (/** @type {{ x: number, y: number }|null} */ at) => {
      this.pointer = at;
      if ([...this.near].some((layer) => layer.usesPointer)) this.wake();
    };
    on(document, 'pointermove', (e) => { if (e.pointerType !== 'touch') point({ x: e.clientX, y: e.clientY }); });
    on(document.documentElement, 'pointerleave', (e) => { if (e.target === document.documentElement) point(null); });
    // Paper gets the elements themselves.
    on(window, 'beforeprint', () => { this.printing = true; for (const layer of this.near) layer.give(); });
    on(window, 'afterprint', () => { this.printing = false; this.wake(); });
    on(document, 'visibilitychange', () => { if (!document.hidden) this.refresh(); });
    on(document.fonts, 'loadingdone', () => {
      for (const layer of this.near) if (!layer.isImage) layer.key = '';
      this.refresh();
    });
  }

  #gpu() {
    const gpu = new Gpu();
    gpu.onlost = () => {
      for (const layer of this.layers.values()) layer.unload();
      const again = performance.now() - this.lost > 10_000;
      this.lost = performance.now();
      if (!again) return; // twice in a row: leave the page alone
      this.gpu = this.#gpu();
      for (const layer of this.near) this.load(layer);
    };
    return gpu;
  }

  /** @param {Layer} layer */
  add(layer) {
    const old = this.layers.get(layer.el);
    if (old) this.remove(old);
    this.layers.set(layer.el, layer);
    this.eyes.observe(layer.el);
    if (!layer.isImage) this.edits.observe(layer.el, { subtree: true, childList: true, characterData: true, attributes: true });
  }

  /** @param {Layer} layer */
  remove(layer) {
    layer.unload();
    this.near.delete(layer);
    if (this.layers.get(layer.el) !== layer) return;
    this.layers.delete(layer.el);
    this.eyes.unobserve(layer.el);
  }

  /** @param {Layer} layer */
  async load(layer) {
    const { gpu } = this;
    if (await gpu.start() && this.near.has(layer) && (await layer.load(gpu))) this.wake();
  }

  /** Makes new pictures of whatever no longer matches the one it has. */
  refresh() {
    for (const layer of this.near) {
      layer.rect = null; // what moved in the meantime didn't scroll
      if (!layer.ready || layer.outdated()) this.load(layer);
    }
    this.wake();
  }

  #refreshSoon = () => {
    clearTimeout(this.soon);
    this.soon = setTimeout(() => this.refresh(), 150);
  };

  /** @param {IntersectionObserverEntry[]} entries */
  #seen(entries) {
    for (const { target, isIntersecting } of entries) {
      const layer = this.layers.get(target);
      if (!layer || isIntersecting === this.near.has(layer)) continue;
      if (isIntersecting) {
        this.near.add(layer);
        this.load(layer);
      } else {
        this.near.delete(layer);
        layer.unload();
        layer.rect = null;
      }
    }
  }

  /** The text changed, so its picture is wrong from now on. @param {MutationRecord[]} records */
  #edited(records) {
    for (const layer of this.near) {
      if (!layer.isImage && records.some(({ target }) => layer.el.contains(target))) layer.unload();
    }
    this.#refreshSoon();
  }

  /** For a moment, even if nothing moves yet: some libraries scroll a little after the event. */
  wake = () => {
    this.awakeUntil = performance.now() + 250;
    this.raf ||= requestAnimationFrame(this.#frame);
  };

  #frame = (/** @type {number} */ now) => {
    this.raf = 0;
    const dt = this.last ? Math.min(Math.max(now - this.last, 1), 100) : 1000 / 60;
    this.last = now;
    const push = this.push?.() ?? null;
    const tier = this.budget?.tier;
    const off = this.printing || tier === 'minimal';

    // All the reading before all the writing, or every element costs a layout.
    const layers = [...this.near];
    for (const layer of layers) layer.look(dt, push, this.pointer);
    const show = off ? [] : layers.filter((layer) => {
      if (!layer.wanted()) return false;
      if (layer.shown || !layer.outdated()) return true;
      this.load(layer);
      return false;
    });
    for (const layer of show) layer.dress();
    for (const layer of show) layer.align();
    for (const layer of layers) if (!show.includes(layer)) layer.give();

    const { device } = this.gpu;
    if (device && show.length) {
      const encoder = device.createCommandEncoder();
      let drawn = false;
      for (const layer of show) {
        layer.take(now);
        drawn = layer.draw(device, encoder, now, tier === 'reduced' ? 0.45 : 1) || drawn;
      }
      if (drawn) device.queue.submit([encoder.finish()]);
    }

    if (this.push || now < this.awakeUntil || layers.some((layer) => layer.busy)) {
      this.raf ||= requestAnimationFrame(this.#frame);
    } else {
      this.last = 0;
    }
  };

  close() {
    this.stop.abort();
    cancelAnimationFrame(this.raf);
    clearTimeout(this.soon);
    this.eyes.disconnect();
    this.edits.disconnect();
    for (const layer of this.layers.values()) layer.unload();
    this.layers.clear();
    this.near.clear();
    this.gpu.destroy();
  }
}
