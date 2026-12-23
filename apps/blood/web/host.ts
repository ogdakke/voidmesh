import type { GpuColorConfig } from "#renderer/gpu-color-space.ts";
import dotGridSource from "#renderer/dot-grid.wgsl?raw";
import { RECORD_BYTES, type PlannedFrame } from "./engine.ts";
import processSource from "./shaders/process.wgsl?raw";
import processVideoSource from "./shaders/process-video.wgsl?raw";
import worldOwnSource from "./shaders/world-own.wgsl?raw";
import worldTilesSource from "./shaders/world-tiles.wgsl?raw";
import worldVideoSource from "./shaders/world-video.wgsl?raw";

// The words of a frame, as `render/frame.blood` writes them.
const OP_TEXTURE = 1;
const OP_DROP = 2;
const OP_GROW = 3;
const OP_UPLOAD = 4;
const OP_BEGIN = 5;
const OP_DRAW = 6;
const OP_END = 7;
const OP_CANVAS = 8;
const OP_TILES = 9;
const OP_OWN = 10;

const KIND_SCRATCH = 0;
const KIND_SOURCE = 2;

const VIDEO_BIT = 0x8000_0000;
const GLYPHS = 0xffff_ffff;

const ENTRY_POINTS = [
  "fs_adjust",
  "fs_down",
  "fs_up",
  "fs_glow_down",
  "fs_effect",
  "fs_post",
  "fs_glow_up",
  "fs_mix",
];
const PIPE_EFFECT = 4;
const PIPE_POST = 5;
const PIPE_GLOW_UP = 6;
/** The passes that can be the first to read a source: adjust, blur's first and the effect. */
const FIRST_PIPES = [0, 1, PIPE_EFFECT];
const ADDED: GPUBlendComponent = { srcFactor: "one", dstFactor: "one", operation: "add" };

const ATLAS_SIDE = 1024;
const BLOCK_BYTES = 512;
const GRID_BYTES = 64;
const WORLD_BYTES = 48;

/** Side limit of the canvas sources are resized on; a batch that outgrows it goes in parts. */
const STAGE_SIDE = 2048;

/** Where an asset's picture comes from. */
export type AssetSource =
  | { kind: "image"; image: ImageBitmap; opaque: boolean }
  | { kind: "video"; video: HTMLVideoElement };

interface Texture {
  texture: GPUTexture;
  view: GPUTextureView;
}

interface Upload {
  source: Extract<AssetSource, { kind: "image" }>;
  target: GPUTexture;
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
  stageX: number;
  stageY: number;
}

interface Stage {
  canvas: OffscreenCanvas;
  context: OffscreenCanvasRenderingContext2D;
}

export interface GridLook {
  fineGridSize: number;
  fadeFactor: number;
  dotSize: number;
  backgroundColor: readonly [number, number, number, number];
  dotColor: readonly [number, number, number, number];
}

export interface HostStats {
  atlasBytes: number;
  scratchBytes: number;
  sourceAllocations: number;
  outputAllocations: number;
  uploads: number;
  instanceBytes: number;
  videoImports: number;
}

/**
 * Carries out the frames the Blood engine plans: it owns every WebGPU object and decides
 * nothing about what to draw.
 */
export class WebGpuHost {
  readonly #device: GPUDevice;
  readonly #color: GpuColorConfig;
  readonly #outputFormat: GPUTextureFormat;
  readonly #assets: Map<number, AssetSource> = new Map();
  readonly #textures: Map<number, Texture> = new Map();
  readonly #sampler: GPUSampler;
  readonly #processLayout: GPUBindGroupLayout;
  readonly #videoLayout: GPUBindGroupLayout;
  readonly #processModule: GPUShaderModule;
  readonly #videoModule: GPUShaderModule;
  readonly #pipelines: Map<number, GPURenderPipeline> = new Map();
  readonly #preparing: Set<number> = new Set();
  readonly #worldLayout: GPUBindGroupLayout;
  readonly #tilesLayout: GPUBindGroupLayout;
  readonly #ownLayout: GPUBindGroupLayout;
  readonly #ownVideoLayout: GPUBindGroupLayout;
  readonly #tilesPipeline: GPURenderPipeline;
  readonly #ownPipeline: GPURenderPipeline;
  readonly #ownVideoPipeline: GPURenderPipeline;
  readonly #gridPipeline: GPURenderPipeline;
  readonly #gridBuffer: GPUBuffer;
  readonly #gridBind: GPUBindGroup;
  readonly #gridData = new Float32Array(GRID_BYTES / 4);
  readonly #worldBuffer: GPUBuffer;
  readonly #blank: Texture;
  readonly #glyphs: Texture;
  #uniforms: GPUBuffer;
  #insts: GPUBuffer;
  #mats: GPUBuffer;
  #worldBind: GPUBindGroup | null = null;
  #atlas: Texture | null = null;
  #atlasBind: GPUBindGroup | null = null;
  readonly #layerViews: GPUTextureView[] = [];
  /** Bind groups by texture: they go with it. */
  readonly #processBinds: Map<number, Map<number, GPUBindGroup>> = new Map();
  readonly #ownBinds: Map<number, GPUBindGroup> = new Map();
  readonly #frameVideos: Map<number, GPUExternalTexture> = new Map();
  readonly #opaqueUploads: Upload[] = [];
  readonly #alphaUploads: Upload[] = [];
  #opaqueStage: Stage | null = null;
  #alphaStage: Stage | null = null;
  readonly #stageTextures: Map<GPUTextureFormat, GPUTexture> = new Map();
  readonly #doomed: GPUTexture[] = [];
  readonly stats: HostStats = {
    atlasBytes: 0,
    scratchBytes: 0,
    sourceAllocations: 0,
    outputAllocations: 0,
    uploads: 0,
    instanceBytes: 0,
    videoImports: 0,
  };

  constructor(options: {
    device: GPUDevice;
    color: GpuColorConfig;
    /** The ASCII effect's glyph sheet (`media/ascii-atlas.png`). */
    glyphs: ImageBitmap;
    /** What processed pictures are kept in. */
    outputFormat?: "rgba8unorm" | "rgba16float";
  }) {
    const { device, color } = options;
    this.#device = device;
    this.#color = color;
    this.#outputFormat = options.outputFormat ?? "rgba8unorm";
    this.#sampler = device.createSampler({ magFilter: "linear", minFilter: "linear" });

    const { FRAGMENT, VERTEX } = GPUShaderStage;
    const texture = (binding: number): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: FRAGMENT,
      texture: {},
    });
    const processEntries = (source: GPUBindGroupLayoutEntry): GPUBindGroupLayoutEntry[] => [
      {
        binding: 0,
        visibility: FRAGMENT | VERTEX,
        buffer: { hasDynamicOffset: true, minBindingSize: BLOCK_BYTES },
      },
      source,
      { binding: 2, visibility: FRAGMENT, sampler: {} },
      texture(3),
    ];
    const layout = (label: string, entries: GPUBindGroupLayoutEntry[]): GPUBindGroupLayout =>
      device.createBindGroupLayout({ label, entries });
    const video = (binding: number): GPUBindGroupLayoutEntry => ({
      binding,
      visibility: FRAGMENT,
      externalTexture: {},
    });
    this.#processLayout = layout("Blood process", processEntries(texture(1)));
    this.#videoLayout = layout("Blood process video", processEntries(video(1)));
    this.#processModule = device.createShaderModule({ code: processSource });
    this.#videoModule = device.createShaderModule({ code: processVideoSource });

    this.#worldLayout = layout("Blood world", [
      { binding: 0, visibility: VERTEX, buffer: {} },
      { binding: 1, visibility: FRAGMENT, sampler: {} },
      { binding: 2, visibility: VERTEX, buffer: { type: "read-only-storage" } },
      { binding: 3, visibility: VERTEX, buffer: { type: "read-only-storage" } },
    ]);
    this.#tilesLayout = layout("Blood tiles", [
      { binding: 0, visibility: FRAGMENT, texture: { viewDimension: "2d-array" } },
    ]);
    this.#ownLayout = layout("Blood own texture", [texture(0)]);
    this.#ownVideoLayout = layout("Blood video", [video(0)]);
    const world = (code: string, picture: GPUBindGroupLayout): GPURenderPipeline => {
      const module = device.createShaderModule({ code });
      return device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.#worldLayout, picture] }),
        vertex: { module, entryPoint: "vs_world" },
        fragment: {
          module,
          entryPoint: "fs_world",
          targets: [
            {
              format: color.canvasFormat,
              blend: {
                color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
                alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
              },
            },
          ],
        },
        primitive: { topology: "triangle-strip" },
      });
    };
    this.#tilesPipeline = world(worldTilesSource, this.#tilesLayout);
    this.#ownPipeline = world(worldOwnSource, this.#ownLayout);
    this.#ownVideoPipeline = world(worldVideoSource, this.#ownVideoLayout);

    const grid = device.createShaderModule({ code: dotGridSource });
    this.#gridPipeline = device.createRenderPipeline({
      layout: "auto",
      vertex: { module: grid, entryPoint: "vs_main" },
      fragment: { module: grid, entryPoint: "fs_main", targets: [{ format: color.canvasFormat }] },
    });
    this.#gridBuffer = this.#buffer("Blood grid", GRID_BYTES, GPUBufferUsage.UNIFORM);
    this.#gridBind = device.createBindGroup({
      layout: this.#gridPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: this.#gridBuffer } }],
    });
    this.#worldBuffer = this.#buffer("Blood camera", WORLD_BYTES, GPUBufferUsage.UNIFORM);
    this.#uniforms = this.#buffer("Blood uniforms", BLOCK_BYTES * 64, GPUBufferUsage.UNIFORM);
    this.#insts = this.#buffer("Blood instances", RECORD_BYTES * 256, GPUBufferUsage.STORAGE);
    this.#mats = this.#buffer("Blood materials", RECORD_BYTES * 256, GPUBufferUsage.STORAGE);

    this.#blank = this.#makeTexture(1, 1, "rgba8unorm");
    this.#glyphs = this.#makeTexture(options.glyphs.width, options.glyphs.height, "rgba8unorm");
    // The sheet holds distances, not colours: they are copied as they are.
    device.queue.copyExternalImageToTexture(
      { source: options.glyphs },
      { texture: this.#glyphs.texture },
      [options.glyphs.width, options.glyphs.height],
    );
  }

  /** What asset `id`, as the engine numbers them, looks like. */
  setAsset(id: number, source: AssetSource): void {
    this.#assets.set(id, source);
  }

  removeAsset(id: number): void {
    this.#assets.delete(id);
  }

  /** Encode and submit `frame` into `target`. */
  render(frame: PlannedFrame, target: GPUTexture, grid: GridLook): void {
    const { queue } = this.#device;
    this.#insts = this.#store("Blood instances", this.#insts, frame.insts);
    this.#mats = this.#store("Blood materials", this.#mats, frame.mats);
    this.stats.instanceBytes += frame.insts.bytes.byteLength;
    if (frame.uniforms.byteLength > this.#uniforms.size) {
      this.#uniforms.destroy();
      const size = 2 ** Math.ceil(Math.log2(frame.uniforms.byteLength));
      this.#uniforms = this.#buffer("Blood uniforms", size, GPUBufferUsage.UNIFORM);
      this.#processBinds.clear();
    }
    if (frame.uniforms.length > 0) queue.writeBuffer(this.#uniforms, 0, frame.uniforms);
    queue.writeBuffer(this.#worldBuffer, 0, frame.world);
    this.#writeGrid(frame.world, grid);

    const encoder = this.#device.createCommandEncoder({ label: "Blood frame" });
    this.#execute(frame.ops, encoder, target.createView());
    this.#flushUploads(this.#opaqueUploads, false);
    this.#flushUploads(this.#alphaUploads, true);
    queue.submit([encoder.finish()]);
    for (const texture of this.#doomed) texture.destroy();
    this.#doomed.length = 0;
    this.#frameVideos.clear();
  }

  destroy(): void {
    for (const { texture } of this.#textures.values()) texture.destroy();
    this.#textures.clear();
    for (const texture of [this.#atlas, this.#blank, this.#glyphs]) texture?.texture.destroy();
    for (const texture of this.#stageTextures.values()) texture.destroy();
    for (const buffer of [
      this.#uniforms,
      this.#insts,
      this.#mats,
      this.#worldBuffer,
      this.#gridBuffer,
    ]) {
      buffer.destroy();
    }
    this.#assets.clear();
  }

  #execute(ops: Uint32Array, encoder: GPUCommandEncoder, target: GPUTextureView): void {
    let pass: GPURenderPassEncoder | null = null;
    let format = this.#outputFormat;
    let bound: GPURenderPipeline | null = null;
    let at = 0;
    const next = (): number => ops[at++] ?? 0;
    while (at < ops.length) {
      const op = next();
      switch (op) {
        case OP_TEXTURE: {
          const id = next();
          this.#create(id, next(), next(), next());
          break;
        }
        case OP_DROP:
          this.#drop(next());
          break;
        case OP_GROW:
          this.#grow(next());
          break;
        case OP_UPLOAD: {
          const asset = next();
          const texture = next();
          const layer = next();
          this.#queueUpload(asset, texture, layer, [next(), next(), next(), next()]);
          break;
        }
        case OP_BEGIN: {
          const id = next();
          const layer = next();
          const clear = next() !== 0;
          const view = id === 0 ? this.#layerView(layer) : this.#texture(id).view;
          format = id === 0 ? this.#outputFormat : this.#texture(id).texture.format;
          pass = encoder.beginRenderPass({
            colorAttachments: [
              {
                view,
                loadOp: clear ? "clear" : "load",
                storeOp: "store",
                clearValue: [0, 0, 0, 0],
              },
            ],
          });
          bound = null;
          break;
        }
        case OP_DRAW: {
          if (!pass) throw new Error("Blood frame draws outside a pass");
          const pipe = next();
          const variant = next();
          const source = next();
          const aux = next();
          const block = next();
          const [x, y, width, height] = [next(), next(), next(), next()];
          const [clipX, clipY, clipWidth, clipHeight] = [next(), next(), next(), next()];
          const pipeline = this.#pipeline(pipe, variant, source >= VIDEO_BIT, format);
          if (pipeline !== bound) {
            pass.setPipeline(pipeline);
            bound = pipeline;
          }
          pass.setBindGroup(0, this.#processBind(source, aux), [block * BLOCK_BYTES]);
          pass.setViewport(x, y, width, height, 0, 1);
          pass.setScissorRect(clipX, clipY, clipWidth, clipHeight);
          pass.draw(3);
          break;
        }
        case OP_END:
          pass?.end();
          pass = null;
          break;
        case OP_CANVAS:
          pass = encoder.beginRenderPass({
            colorAttachments: [
              { view: target, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 0] },
            ],
          });
          pass.setPipeline(this.#gridPipeline);
          pass.setBindGroup(0, this.#gridBind);
          pass.draw(3);
          pass.setBindGroup(0, this.#getWorldBind());
          bound = null;
          break;
        case OP_TILES: {
          const first = next();
          const count = next();
          if (!pass || !this.#atlasBind) break;
          if (bound !== this.#tilesPipeline) {
            pass.setPipeline(this.#tilesPipeline);
            pass.setBindGroup(1, this.#atlasBind);
            bound = this.#tilesPipeline;
          }
          pass.draw(4, count, 0, first);
          break;
        }
        case OP_OWN: {
          const slot = next();
          const source = next();
          if (!pass) break;
          const pipeline = source >= VIDEO_BIT ? this.#ownVideoPipeline : this.#ownPipeline;
          if (bound !== pipeline) {
            pass.setPipeline(pipeline);
            bound = pipeline;
          }
          pass.setBindGroup(1, this.#ownBind(source));
          pass.draw(4, 1, 0, slot);
          break;
        }
        default:
          throw new Error(`Unknown Blood frame op ${op} at ${at - 1}`);
      }
    }
    pass?.end();
  }

  #buffer(label: string, size: number, usage: GPUBufferUsageFlags): GPUBuffer {
    return this.#device.createBuffer({
      label,
      size,
      usage: usage | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
    });
  }

  /** Write changed records, in a larger buffer when they outgrow theirs. */
  #store(
    label: string,
    buffer: GPUBuffer,
    { from, bytes }: { from: number; bytes: Uint8Array<ArrayBuffer> },
  ): GPUBuffer {
    if (bytes.byteLength === 0) return buffer;
    const end = from * RECORD_BYTES + bytes.byteLength;
    let current = buffer;
    if (end > buffer.size) {
      current = this.#buffer(label, 2 ** Math.ceil(Math.log2(end)), GPUBufferUsage.STORAGE);
      if (from > 0) {
        const encoder = this.#device.createCommandEncoder();
        encoder.copyBufferToBuffer(buffer, 0, current, 0, Math.min(buffer.size, current.size));
        this.#device.queue.submit([encoder.finish()]);
      }
      buffer.destroy();
      this.#worldBind = null;
    }
    this.#device.queue.writeBuffer(current, from * RECORD_BYTES, bytes);
    return current;
  }

  #writeGrid(world: Float32Array, grid: GridLook): void {
    const [width = 1, height = 1, zoom = 1, , x = 0, y = 0] = world;
    this.#gridData.set([width, height, x, y, zoom, grid.fineGridSize, grid.dotSize]);
    this.#gridData[7] = grid.fadeFactor;
    this.#gridData.set(grid.backgroundColor, 8);
    this.#gridData.set(grid.dotColor, 12);
    this.#device.queue.writeBuffer(this.#gridBuffer, 0, this.#gridData);
  }

  #makeTexture(width: number, height: number, format: GPUTextureFormat, layers = 1): Texture {
    const texture = this.#device.createTexture({
      size: [width, height, layers],
      format,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC,
    });
    return { texture, view: texture.createView() };
  }
  #texture(id: number): Texture {
    const texture = this.#textures.get(id);
    if (!texture) throw new Error(`Blood frame reads texture ${id}, which it never made`);
    return texture;
  }

  #create(id: number, width: number, height: number, kind: number): void {
    const format =
      kind === KIND_SCRATCH
        ? this.#color.intermediateFormat
        : kind === KIND_SOURCE
          ? "rgba8unorm"
          : this.#outputFormat;
    this.#textures.set(id, this.#makeTexture(width, height, format));
    if (kind === KIND_SCRATCH) this.stats.scratchBytes += width * height * 8;
    else if (kind === KIND_SOURCE) this.stats.sourceAllocations++;
    else this.stats.outputAllocations++;
  }

  #drop(id: number): void {
    const { texture } = this.#texture(id);
    if (texture.format === this.#color.intermediateFormat && this.#outputFormat !== texture.format)
      this.stats.scratchBytes -= texture.width * texture.height * 8;
    // This frame may still read it.
    this.#doomed.push(texture);
    this.#textures.delete(id);
    this.#processBinds.delete(id);
    this.#ownBinds.delete(id);
  }

  /** A larger atlas with what the old one holds, copied before anything is uploaded to it. */
  #grow(layers: number): void {
    const old = this.#atlas;
    // One layer isn't an array to a shader.
    const count = Math.max(2, layers);
    const texture = this.#device.createTexture({
      label: "Blood atlas",
      size: [ATLAS_SIDE, ATLAS_SIDE, count],
      format: this.#outputFormat,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.RENDER_ATTACHMENT |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.COPY_SRC,
    });
    if (old) {
      // What this frame asked for so far belongs in the copy.
      this.#flushUploads(this.#opaqueUploads, false);
      this.#flushUploads(this.#alphaUploads, true);
      const encoder = this.#device.createCommandEncoder({ label: "Blood atlas growth" });
      encoder.copyTextureToTexture({ texture: old.texture }, { texture }, [
        ATLAS_SIDE,
        ATLAS_SIDE,
        old.texture.depthOrArrayLayers,
      ]);
      this.#device.queue.submit([encoder.finish()]);
      old.texture.destroy();
    }
    const view = texture.createView({ dimension: "2d-array" });
    this.#atlas = { texture, view };
    this.#layerViews.length = 0;
    this.#atlasBind = this.#device.createBindGroup({
      layout: this.#tilesLayout,
      entries: [{ binding: 0, resource: view }],
    });
    this.stats.atlasBytes =
      ATLAS_SIDE * ATLAS_SIDE * count * (this.#outputFormat === "rgba16float" ? 8 : 4);
  }

  #layerView(layer: number): GPUTextureView {
    if (!this.#atlas) throw new Error("Blood frame draws into an atlas it never made");
    return (this.#layerViews[layer] ??= this.#atlas.texture.createView({
      dimension: "2d",
      baseArrayLayer: layer,
      arrayLayerCount: 1,
    }));
  }

  /**
   * Compile what an effect needs before a frame draws with it: a pipeline first compiled in a
   * frame holds that frame up. `variant` is the effect pass's (`effectVariant` in `look.ts`).
   */
  async prepare(variant: number, { video, passes }: { video: boolean; passes: boolean }) {
    const scratch = this.#color.intermediateFormat;
    const output = this.#outputFormat;
    const wanted: Array<[pipe: number, video: boolean, format: GPUTextureFormat]> = [
      [PIPE_EFFECT, video, output],
    ];
    if (passes) {
      wanted.push([PIPE_EFFECT, false, output], [PIPE_POST, false, output]);
      for (const pipe of ENTRY_POINTS.keys()) wanted.push([pipe, false, scratch]);
      if (video) for (const pipe of FIRST_PIPES) wanted.push([pipe, true, scratch]);
    }
    await Promise.all(
      wanted.map(async ([pipe, fromVideo, format]) => {
        const key = this.#pipelineKey(pipe, variant, fromVideo, format);
        if (this.#pipelines.has(key) || this.#preparing.has(key)) return;
        this.#preparing.add(key);
        const pipeline = await this.#device.createRenderPipelineAsync(
          this.#describe(pipe, variant, fromVideo, format),
        );
        this.#preparing.delete(key);
        if (!this.#pipelines.has(key)) this.#pipelines.set(key, pipeline);
      }),
    );
  }

  #pipelineKey(pipe: number, variant: number, video: boolean, format: GPUTextureFormat): number {
    const effect = pipe === PIPE_EFFECT ? variant : 0;
    return effect * 32 + pipe * 4 + (video ? 2 : 0) + (format === this.#outputFormat ? 1 : 0);
  }

  #pipeline(
    pipe: number,
    variant: number,
    video: boolean,
    format: GPUTextureFormat,
  ): GPURenderPipeline {
    const key = this.#pipelineKey(pipe, variant, video, format);
    let pipeline = this.#pipelines.get(key);
    if (!pipeline) {
      pipeline = this.#device.createRenderPipeline(this.#describe(pipe, variant, video, format));
      this.#pipelines.set(key, pipeline);
    }
    return pipeline;
  }

  #describe(
    pipe: number,
    variant: number,
    video: boolean,
    format: GPUTextureFormat,
  ): GPURenderPipelineDescriptor {
    const effect = pipe === PIPE_EFFECT ? variant : 0;
    const module = video ? this.#videoModule : this.#processModule;
    const entryPoint = ENTRY_POINTS[pipe];
    if (entryPoint === undefined) throw new Error(`Unknown Blood pass ${pipe}`);
    const constants = {
      EFFECT: effect >> 3,
      KIND: effect & 7,
      P3: Number(this.#color.supportsP3),
    };
    return {
      label: `Blood ${entryPoint} ${variant}`,
      layout: this.#device.createPipelineLayout({
        bindGroupLayouts: [video ? this.#videoLayout : this.#processLayout],
      }),
      vertex: { module, entryPoint: "vs_full", constants },
      fragment: {
        module,
        entryPoint,
        constants,
        targets: [
          { format, ...(pipe === PIPE_GLOW_UP && { blend: { color: ADDED, alpha: ADDED } }) },
        ],
      },
    };
  }

  #processBind(source: number, aux: number): GPUBindGroup {
    const video = source >= VIDEO_BIT;
    let binds = video ? undefined : this.#processBinds.get(source);
    const cached = binds?.get(aux);
    if (cached) return cached;
    const auxView = aux === GLYPHS ? this.#glyphs : aux === 0 ? this.#blank : this.#texture(aux);
    const bind = this.#device.createBindGroup({
      layout: video ? this.#videoLayout : this.#processLayout,
      entries: [
        { binding: 0, resource: { buffer: this.#uniforms, size: BLOCK_BYTES } },
        {
          binding: 1,
          resource: video ? this.#importVideo(source) : this.#texture(source).view,
        },
        { binding: 2, resource: this.#sampler },
        { binding: 3, resource: auxView.view },
      ],
    });
    // A video's import is this frame's only, and so is what binds it.
    if (!video) {
      if (!binds) this.#processBinds.set(source, (binds = new Map()));
      binds.set(aux, bind);
    }
    return bind;
  }

  #ownBind(source: number): GPUBindGroup {
    if (source >= VIDEO_BIT) {
      return this.#device.createBindGroup({
        layout: this.#ownVideoLayout,
        entries: [{ binding: 0, resource: this.#importVideo(source) }],
      });
    }
    let bind = this.#ownBinds.get(source);
    if (!bind) {
      bind = this.#device.createBindGroup({
        layout: this.#ownLayout,
        entries: [{ binding: 0, resource: this.#texture(source).view }],
      });
      this.#ownBinds.set(source, bind);
    }
    return bind;
  }

  #getWorldBind(): GPUBindGroup {
    return (this.#worldBind ??= this.#device.createBindGroup({
      layout: this.#worldLayout,
      entries: [
        { binding: 0, resource: { buffer: this.#worldBuffer } },
        { binding: 1, resource: this.#sampler },
        { binding: 2, resource: { buffer: this.#insts } },
        { binding: 3, resource: { buffer: this.#mats } },
      ],
    }));
  }

  #importVideo(source: number): GPUExternalTexture {
    const imported = this.#frameVideos.get(source);
    if (imported) return imported;
    const asset = this.#assets.get((source & ~VIDEO_BIT) >>> 0);
    if (asset?.kind !== "video") throw new Error("Blood frame reads a video that isn't there");
    const texture = this.#device.importExternalTexture({
      source: asset.video,
      colorSpace: this.#color.textureColorSpace,
    });
    this.stats.videoImports++;
    this.#frameVideos.set(source, texture);
    return texture;
  }

  #queueUpload(
    asset: number,
    texture: number,
    layer: number,
    [x, y, width, height]: [number, number, number, number],
  ): void {
    const source = this.#assets.get(asset);
    if (source?.kind !== "image") throw new Error(`Blood frame uploads asset ${asset}, no image`);
    const target = texture === 0 ? this.#atlas?.texture : this.#texture(texture).texture;
    if (!target) throw new Error("Blood frame uploads into an atlas it never made");
    this.stats.uploads++;
    const upload = { source, target, layer, x, y, width, height, stageX: 0, stageY: 0 };
    if (source.image.width === width && source.image.height === height) {
      this.#copy(source.image, 0, 0, upload);
    } else {
      (source.opaque ? this.#opaqueUploads : this.#alphaUploads).push(upload);
    }
  }

  /** Resize what's pending on one canvas, a batch at a time. */
  #flushUploads(pending: Upload[], alpha: boolean): void {
    let start = 0;
    while (start < pending.length) {
      let end = start;
      let x = 0;
      let y = 0;
      let row = 0;
      let used = 0;
      for (; end < pending.length; end++) {
        const upload = pending[end]!;
        if (x > 0 && x + upload.width > STAGE_SIDE) {
          y += row;
          x = 0;
          row = 0;
        }
        if (y > 0 && y + upload.height > STAGE_SIDE) break;
        upload.stageX = x;
        upload.stageY = y;
        x += upload.width;
        used = Math.max(used, x);
        row = Math.max(row, upload.height);
      }
      const stage = this.#getStage(alpha, used, y + row);
      for (let index = start; index < end; index++) {
        const { source, stageX, stageY, width, height } = pending[index]!;
        stage.context.drawImage(source.image, stageX, stageY, width, height);
      }
      this.#copyStage(stage.canvas, pending.slice(start, end), used, y + row);
      start = end;
    }
    pending.length = 0;
  }

  /**
   * Copy a batch's pictures from the canvas they were resized on. Every copy from a canvas costs
   * a snapshot of all of it, so it's read once, into a texture the pictures are copied from.
   */
  #copyStage(canvas: OffscreenCanvas, uploads: Upload[], width: number, height: number): void {
    const [only] = uploads;
    if (only && uploads.length === 1) {
      this.#copy(canvas, only.stageX, only.stageY, only);
      return;
    }
    const encoder = this.#device.createCommandEncoder({ label: "Blood uploads" });
    for (const format of new Set(uploads.map(({ target }) => target.format))) {
      const stage = this.#getStageTexture(format, width, height);
      this.#device.queue.copyExternalImageToTexture(
        { source: canvas },
        { texture: stage, colorSpace: this.#color.textureColorSpace },
        [width, height],
      );
      for (const upload of uploads) {
        if (upload.target.format !== format) continue;
        encoder.copyTextureToTexture(
          { texture: stage, origin: [upload.stageX, upload.stageY] },
          { texture: upload.target, origin: [upload.x, upload.y, upload.layer] },
          [upload.width, upload.height],
        );
      }
    }
    this.#device.queue.submit([encoder.finish()]);
  }

  #getStageTexture(format: GPUTextureFormat, width: number, height: number): GPUTexture {
    const existing = this.#stageTextures.get(format);
    if (existing && existing.width >= width && existing.height >= height) return existing;
    const { texture } = this.#makeTexture(
      Math.max(width, existing?.width ?? 0),
      Math.max(height, existing?.height ?? 0),
      format,
    );
    existing?.destroy();
    this.#stageTextures.set(format, texture);
    return texture;
  }

  #getStage(alpha: boolean, width: number, height: number): Stage {
    const existing = alpha ? this.#alphaStage : this.#opaqueStage;
    if (existing) {
      const { canvas, context } = existing;
      if (canvas.width < width || canvas.height < height) {
        canvas.width = Math.max(canvas.width, width);
        canvas.height = Math.max(canvas.height, height);
      } else if (alpha) {
        context.clearRect(0, 0, width, height);
      }
      return existing;
    }
    const canvas = new OffscreenCanvas(width, height);
    // Decoded pictures are in memory, so shrinking them there beats sending all of each to the GPU.
    const context = canvas.getContext("2d", { alpha, willReadFrequently: true });
    if (!context) throw new Error("Could not create the Blood upload canvas");
    const stage = { canvas, context };
    if (alpha) this.#alphaStage = stage;
    else this.#opaqueStage = stage;
    return stage;
  }

  #copy(
    source: ImageBitmap | OffscreenCanvas,
    fromX: number,
    fromY: number,
    { target, layer, x, y, width, height }: Upload,
  ): void {
    this.#device.queue.copyExternalImageToTexture(
      { source, origin: [fromX, fromY] },
      { texture: target, origin: [x, y, layer], colorSpace: this.#color.textureColorSpace },
      [width, height],
    );
  }
}
