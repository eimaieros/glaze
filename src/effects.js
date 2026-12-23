/**
 * An effect is one WGSL function, `fn fs`, and its options. What the function
 * can read is listed in the README under "Your own effect".
 *
 * @typedef {object} State
 * @property {number} speed 0..1, how fast the element is crossing the screen
 * @property {number} progress 0 as it comes in at the bottom, 1 as it leaves at the top
 * @property {number} entered 0..1, how much of it has come in; 1 once it all has, or once it fills the screen
 * @property {number} near 0..1, how much the pointer is on it
 *
 * @typedef {object} Effect
 * @property {string} wgsl
 * @property {Record<string, number>} defaults
 * @property {string[]} [extras] Its own options, in the order they reach `u.opts`.
 * @property {(state: State) => boolean} [still]
 *   True when the picture is just the element. glaze then shows the element
 *   and draws nothing. Without it, the effect is drawn on every frame.
 * @property {boolean} [entrance]
 *   Brings the element in, so it only takes one that hasn't been seen yet.
 */

/** @type {Record<'displace'|'reveal'|'rgb'|'bulge', Effect> & Record<string, Effect>} */
export const EFFECTS = {
  /** Liquid, pulled along the direction of travel. */
  displace: {
    defaults: { strength: 0.5, scale: 6 },
    extras: ['scale'],
    still: ({ speed }) => speed === 0,
    // The 0.4 keeps some of the warp in the middle, where people look.
    wgsl: /* wgsl */ `
@fragment fn fs(@location(0) uv : vec2f) -> @location(0) vec4f {
  let p = vec2f(uv.x * u.size.x / u.size.y, uv.y) * max(u.opts.x, 0.5);
  let along = fbm(p + u.time * vec2f(0.10, 0.06)) - 0.5;
  let across = fbm(p + 17.0 + u.time * vec2f(-0.08, 0.11)) - 0.5;
  let edge = 0.4 + 0.6 * smoothstep(0.0, 0.55, length(uv - 0.5));
  let pull = u.velocity * along + 0.6 * u.velocity.yx * across;
  return pick(uv + pull * u.strength * 0.26 * edge * min(u.size.x, u.size.y) / u.size);
}`,
  },

  /** Comes in behind a torn edge. */
  reveal: {
    defaults: { strength: 1 },
    entrance: true,
    still: ({ entered }) => entered === 1,
    wgsl: /* wgsl */ `
@fragment fn fs(@location(0) uv : vec2f) -> @location(0) vec4f {
  let tear = 0.35 * u.strength;
  let grain = fbm(vec2f(uv.x * u.size.x / u.size.y, uv.y) * 4.0);
  let come = clamp(u.entered * 1.3 - 0.3, 0.0, 1.0);
  let mask = smoothstep(0.0, 0.35, come * (1.35 + tear) - uv.y - grain * tear);
  let lead = smoothstep(0.0, 0.12, mask) * (1.0 - smoothstep(0.12, 0.4, mask));
  let c = pick(uv);
  return vec4f(c.rgb + lead * 0.25 * u.strength * c.a, c.a) * mask;
}`,
  },

  /** Red and blue pulled apart along the direction of travel. */
  rgb: {
    defaults: { strength: 0.35 },
    still: ({ speed }) => speed === 0,
    // Black text has no colours to pull apart, so what sticks out of it is tinted.
    wgsl: /* wgsl */ `
@fragment fn fs(@location(0) uv : vec2f) -> @location(0) vec4f {
  let edge = 0.5 + 0.5 * smoothstep(0.0, 0.7, length(uv - 0.5));
  let off = u.velocity * u.strength * 0.11 * edge * min(u.size.x, u.size.y) / u.size;
  let r = pick(uv + off);
  let g = pick(uv);
  let b = pick(uv - off);
  let a = max(g.a, max(r.a, b.a));
  let tint = (1.0 - g.a) * (r.a * vec3f(0.9, 0.1, 0.2) + b.a * vec3f(0.1, 0.4, 0.9));
  return vec4f(min(vec3f(r.r, g.g, b.b) + tint, vec3f(a)), a);
}`,
  },

  /** A lens that follows the pointer. */
  bulge: {
    defaults: { strength: 0.5 },
    still: ({ near }) => near === 0,
    wgsl: /* wgsl */ `
@fragment fn fs(@location(0) uv : vec2f) -> @location(0) vec4f {
  let d = (uv - u.pointer) * u.size / min(u.size.x, u.size.y);
  let lens = u.near * u.strength * exp(-dot(d, d) * 10.0);
  return pick(mix(uv, u.pointer, lens * 0.8));
}`,
  },
};

/** @param {string} name @returns {Effect} */
export function getEffect(name) {
  if (Object.hasOwn(EFFECTS, name)) return EFFECTS[name];
  throw new RangeError(`glaze: no effect called "${name}". There is ${Object.keys(EFFECTS).join(', ')}`);
}
