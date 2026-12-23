import { getEffect } from './effects.js';
import { Layer } from './layer.js';
import { Page } from './page.js';

export { EFFECTS } from './effects.js';

/** @type {Page|null} */
let page = null;

/**
 * @typedef {object} Options
 * @property {'displace'|'reveal'|'rgb'|'bulge'|(string & {})} [effect] 'displace' if left out
 * @property {number} [strength] 0..1
 * @property {boolean} [respectReducedMotion] true if left out
 * @property {{ tier?: string }} [budget] A framebudget instance. Shared by the page: the last one given counts.
 * @property {() => number|null|undefined} [velocity]
 *   -1..1, instead of the element's own movement; null hands it back. Shared by the page.
 */

/**
 * GPU effects on the elements a page already has.
 *
 * ```js
 * import { glaze } from 'glaze';
 * glaze('#hero img', { effect: 'displace' });
 * ```
 *
 * Without WebGPU, or with reduced motion turned on, it does nothing. If one
 * element can't have the effect, that element stays as it is.
 *
 * @param {string|HTMLElement|Iterable<HTMLElement>} target
 * @param {Options & { [own: string]: unknown }} [options] with the effect's own options, such as `scale`
 * @returns {{ destroy(): void, readonly active: boolean, elements: Layer[] }}
 */
export function glaze(target, options = {}) {
  const { effect: name = 'displace', respectReducedMotion = true, budget, velocity, ...own } = options;
  // A mistake in the call is a mistake on every machine, with or without a GPU.
  const effect = getEffect(name);
  check('strength', own.strength, 0, 1);
  for (const extra of effect.extras ?? []) check(extra, own[extra]);

  const reduced = respectReducedMotion ? globalThis.matchMedia?.('(prefers-reduced-motion: reduce)') : null;
  const able = !!globalThis.navigator?.gpu && typeof IntersectionObserver === 'function' && !reduced?.matches;
  const nodes = able ? resolve(target).filter((node) => node.localName === 'img' || canPrint()) : [];
  if (!nodes.length) return { destroy() {}, active: false, elements: [] };

  const here = (page ??= new Page());
  if (budget) here.budget = budget;
  if (velocity) here.push = velocity;
  const elements = nodes.map((node) => new Layer(node, name, effect, /** @type {any} */ (own)));
  for (const layer of elements) here.add(layer);
  here.wake();

  const destroy = () => {
    reduced?.removeEventListener?.('change', onChange);
    for (const layer of elements.splice(0)) here.remove(layer);
  };
  const onChange = (/** @type {{ matches: boolean }} */ { matches }) => { if (matches) destroy(); };
  reduced?.addEventListener?.('change', onChange);
  return { destroy, elements, get active() { return elements.some((layer) => layer.ready); } };
}

/** Undoes every call, and lets go of the GPU. */
export function destroyAll() {
  page?.close();
  page = null;
}

/** Text and other elements need HTML-in-Canvas; images don't. */
const canPrint = () => typeof GPUQueue === 'function' && 'drawElementImageToTexture' in GPUQueue.prototype;

/** @param {string|HTMLElement|Iterable<HTMLElement>} target @returns {HTMLElement[]} */
function resolve(target) {
  if (typeof target === 'string') return [...document.querySelectorAll(/** @type {'img'} */ (target))];
  return Symbol.iterator in target ? [...target] : [target];
}

/** @param {string} name @param {unknown} value @param {number} [min] @param {number} [max] */
function check(name, value, min = -Infinity, max = Infinity) {
  if (value === undefined || (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max)) return;
  throw new RangeError(`glaze: ${name} must be a ${min === 0 ? 'number from 0 to 1' : 'finite number'}, not ${value}`);
}

export default glaze;
