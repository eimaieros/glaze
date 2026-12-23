/**
 * One device for the whole page and one pipeline per effect. A WebGPU device
 * can draw to any number of canvases, so every element gets its own.
 */

/** What an effect can use. It adds `fn fs` and nothing else. */
export const PRELUDE = /* wgsl */ `
struct Uniforms {
  size     : vec2f,
  velocity : vec2f,
  pointer  : vec2f,
  near     : f32,
  progress : f32,
  strength : f32,
  time     : f32,
  entered  : f32,
  opts     : vec4f,
};
@group(0) @binding(0) var<uniform> u : Uniforms;
@group(0) @binding(1) var samp : sampler;
@group(0) @binding(2) var tex : texture_2d<f32>;

fn hash(p : vec2f) -> f32 {
  var q = fract(p * vec2f(123.34, 456.21));
  q += dot(q, q + 45.32);
  return fract(q.x * q.y);
}
fn noise(p : vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let s = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2f(1.0, 0.0)), s.x),
             mix(hash(i + vec2f(0.0, 1.0)), hash(i + vec2f(1.0, 1.0)), s.x), s.y);
}
fn fbm(p : vec2f) -> f32 {
  return 0.5 * noise(p) + 0.25 * noise(p * 2.0) + 0.125 * noise(p * 4.0) + 0.0625 * noise(p * 8.0);
}
fn pick(uv : vec2f) -> vec4f { return textureSample(tex, samp, uv); }

struct Corner { @builtin(position) at : vec4f, @location(0) uv : vec2f };
@vertex fn vs(@builtin(vertex_index) i : u32) -> Corner {
  let p = vec2f(f32(i & 1u), f32(i >> 1u));
  return Corner(vec4f(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0), p);
}
`;

const PRELUDE_LINES = PRELUDE.split('\n').length;

export class Gpu {
  /** @param {any} [nav] */
  constructor(nav = globalThis.navigator) {
    this.nav = nav;
    /** @type {GPUDevice|null} */
    this.device = null;
    /** @type {GPUBindGroupLayout|null} */
    this.layout = null;
    /** @type {GPUTextureFormat} */
    this.format = 'bgra8unorm';
    /** Photos from phones are often wider than sRGB. @type {PredefinedColorSpace} */
    this.colorSpace = globalThis.matchMedia?.('(color-gamut: p3)').matches ? 'display-p3' : 'srgb';
    /** @type {Map<string, Promise<GPURenderPipeline>>} keyed by the shader's source */
    this.pipelines = new Map();
    /** @type {(() => void)|null} called if the browser takes the device away */
    this.onlost = null;
    /** @type {Promise<boolean>|null} */
    this.starting = null;
  }

  /** False when this machine has no usable GPU. Every caller shares one attempt. */
  start() {
    return (this.starting ??= this.#start());
  }

  async #start() {
    try {
      // The integrated GPU is enough for a few images, and spares the battery.
      const adapter = await this.nav?.gpu?.requestAdapter({ powerPreference: 'low-power' });
      const device = await adapter?.requestDevice();
      if (!device) return false;
      this.device = device;
      this.format = this.nav.gpu.getPreferredCanvasFormat();
      // Written out, because `layout: 'auto'` leaves out what a shader doesn't
      // use, and then the bind group no longer fits it.
      this.layout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
        ],
      });
      device.lost.then((/** @type {GPUDeviceLostInfo} */ { reason }) => {
        this.device = null;
        if (reason !== 'destroyed') this.onlost?.();
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Rejects when the shader doesn't compile, and says why in the console once.
   * @param {string} name
   * @param {string} wgsl
   * @returns {Promise<GPURenderPipeline>}
   */
  pipeline(name, wgsl) {
    let made = this.pipelines.get(wgsl);
    if (!made) {
      this.pipelines.set(wgsl, (made = this.#pipeline(name, wgsl)));
      made.catch((error) => console.warn(`[glaze] ${error.message}`));
    }
    return made;
  }

  /** @param {string} name @param {string} wgsl */
  async #pipeline(name, wgsl) {
    const { device, layout } = this;
    if (!device || !layout) throw new Error('no device');
    device.pushErrorScope('validation');
    const module = device.createShaderModule({ label: `glaze ${name}`, code: PRELUDE + wgsl });
    device.popErrorScope().catch(() => {});
    const wrong = (await module.getCompilationInfo()).messages.find((m) => m.type === 'error');
    // Lines are counted from the effect's own first line.
    if (wrong) throw new Error(`effect "${name}", line ${wrong.lineNum - PRELUDE_LINES + 1}: ${wrong.message}`);
    return device.createRenderPipelineAsync({
      label: `glaze ${name}`,
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-strip' },
    });
  }

  destroy() {
    this.device?.destroy();
    this.device = null;
    this.pipelines.clear();
  }
}
