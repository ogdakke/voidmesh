import { config } from "#config";
import { calculateGridLevel } from "#lib/canvas-math.ts";
import type { RendererResourceStats } from "#renderer/canvas-renderer.ts";
import { detectGpuColorConfig, type GpuColorConfig } from "#renderer/gpu-color-space.ts";
import type { DragSelectMode, RenderState } from "#engine";
import { MediaType, type ShaderCanvasEntity } from "#types/canvas.ts";
import { BloodEngine, type FrameStats, type MarqueeMode } from "../apps/blood/web/engine.ts";
import { WebGpuHost, type GridLook } from "../apps/blood/web/host.ts";
import { effectVariant, encodeLook, needsPasses } from "../apps/blood/web/look.ts";

/** Layers of 1024×1024 the atlas may have: 384 MB at eight bits a channel. */
const MAX_LAYERS = 96;

export type BenchResourceStats = Pick<
  RendererResourceStats,
  "entityTextures" | "processingTextures" | "texturePool" | "composition"
>;

const MARQUEE_MODES: Record<DragSelectMode, MarqueeMode> = {
  replace: "replace",
  additive: "add",
  subtractive: "subtract",
};

export interface BloodRendererOptions {
  /** First-time materials a frame; the web renderer's by default. */
  coldPerFrame: number;
  outputFormat: "rgba8unorm" | "rgba16float";
}

/**
 * The Blood engine behind the render bench's renderer interface: it follows a `RenderState` as
 * the app's renderer does, so both run the same scenarios. Entities are read when the list
 * changes, after which only dirty ones, playing videos, the selection and gestures are.
 */
export class BloodRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly #options: BloodRendererOptions;
  #device: GPUDevice | null = null;
  #context: GPUCanvasContext | null = null;
  #color: GpuColorConfig | null = null;
  #engine: BloodEngine | null = null;
  #host: WebGpuHost | null = null;
  #entities: readonly ShaderCanvasEntity[] | null = null;
  #ids: Map<string, number> = new Map();
  #videos: { entity: ShaderCanvasEntity; asset: number }[] = [];
  #assets: number[] = [];
  #selection: ReadonlySet<string> | null = null;
  #dragging = false;
  #marquee = false;
  #width = 0;
  #height = 0;
  #renderTime = 0;
  #last: FrameStats | null = null;
  #processed = 0;
  #evictions = 0;

  constructor(canvas: HTMLCanvasElement, options: BloodRendererOptions) {
    this.canvas = canvas;
    this.#options = options;
  }

  get device(): GPUDevice | null {
    return this.#device;
  }

  get colorConfig(): GpuColorConfig {
    if (!this.#color) throw new Error("Blood renderer is not initialized");
    return this.#color;
  }

  /** The last frame's counters. */
  get frameStats(): FrameStats | null {
    return this.#last;
  }

  async initialize(): Promise<void> {
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) throw new Error("WebGPU is unavailable");
    const { maxStorageBufferBindingSize, maxBufferSize } = adapter.limits;
    const device = await adapter.requestDevice({
      requiredLimits: { maxStorageBufferBindingSize, maxBufferSize },
    });
    const color = detectGpuColorConfig(device);
    const context = this.canvas.getContext("webgpu");
    if (!context) throw new Error("WebGPU context is unavailable");
    context.configure({
      device,
      format: color.canvasFormat,
      colorSpace: color.canvasColorSpace,
      alphaMode: "premultiplied",
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const response = await fetch("/media/ascii-atlas.png");
    const glyphs = await createImageBitmap(await response.blob(), {
      colorSpaceConversion: "none",
      premultiplyAlpha: "none",
    });
    this.#engine = await BloodEngine.create({ maxLayers: MAX_LAYERS });
    this.#engine.setBudgets({
      cold: this.#options.coldPerFrame,
      resize: config.rendering.lodTransitionsPerFrame,
      pixels: config.rendering.lodTransitionPixelBudget,
      bytes: config.rendering.entityTextureBudgetBytes / 2,
    });
    this.#engine.setScreenSized(config.rendering.continuousOutputFollowsScreen);
    this.#host = new WebGpuHost({
      device,
      color,
      glyphs,
      outputFormat: this.#options.outputFormat,
    });
    this.#device = device;
    this.#context = context;
    this.#color = color;
    await new Promise<void>((resolve) => {
      new ResizeObserver(([entry]) => {
        if (!entry) return;
        this.#width = entry.contentRect.width;
        this.#height = entry.contentRect.height;
        resolve();
      }).observe(this.canvas);
    });
  }

  render(state: RenderState): void {
    const engine = this.#engine;
    const host = this.#host;
    if (!engine || !host || !this.#context) return;
    const start = performance.now();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.floor(this.#width * dpr);
    const height = Math.floor(this.#height * dpr);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    engine.resize(width, height);
    this.#follow(state, engine, host);

    const { offset, zoom } = state.viewport;
    engine.setCamera(offset.x, offset.y, zoom * dpr);
    const frame = engine.frame(start / 1000);
    host.render(frame, this.#context.getCurrentTexture(), gridLook(zoom, dpr));
    this.#last = frame.stats;
    this.#processed += frame.stats.processed;
    this.#evictions += frame.stats.evicted;
    this.#renderTime = performance.now() - start;
  }

  #follow(state: RenderState, engine: BloodEngine, host: WebGpuHost): void {
    if (state.entities !== this.#entities) this.#load(state.entities, engine, host);
    for (const id of state.dirtyEntityIds) {
      const index = state.entityIndices.get(id);
      const entity = index === undefined ? undefined : state.entities[index];
      const bloodId = this.#ids.get(id);
      if (!entity?.textureDirty || bloodId === undefined) continue;
      engine.restyle(bloodId, engine.look(encodeLook(entity.shaderType, entity.shaderParams)));
      this.#prepare(entity, host);
      entity.textureDirty = false;
    }
    for (const { entity, asset } of this.#videos) {
      if (!entity.textureDirty) continue;
      engine.touchAsset(asset);
      entity.textureDirty = false;
    }
    if (state.selectedEntityIds !== this.#selection) {
      this.#selection = state.selectedEntityIds;
      engine.selectAll(false);
      for (const id of state.selectedEntityIds) {
        const index = state.entityIndices.get(id);
        if (index !== undefined) engine.select(index, true);
      }
    }
    const { dragVisual, dragSelectBounds, dragSelectMode } = state;
    if (dragVisual.active) {
      engine.setDrag(dragVisual.offset.x, dragVisual.offset.y);
      this.#dragging = true;
    } else if (this.#dragging) {
      engine.endDrag(false);
      this.#dragging = false;
    }
    if (dragSelectBounds && dragSelectMode) {
      const { x, y, width, height } = dragSelectBounds;
      engine.setMarquee(x, y, x + width, y + height, MARQUEE_MODES[dragSelectMode]);
      this.#marquee = true;
    } else if (this.#marquee) {
      engine.endMarquee(false);
      this.#marquee = false;
    }
  }

  #load(entities: readonly ShaderCanvasEntity[], engine: BloodEngine, host: WebGpuHost): void {
    engine.selectAll(true);
    engine.removeSelected();
    for (const asset of this.#assets) host.removeAsset(asset);
    this.#assets = [];
    this.#videos = [];
    this.#ids = new Map();
    this.#selection = null;
    this.#entities = entities;

    const assets = new Map<object, number>();
    const looks = new Map<object, Map<string, number>>();
    const prepared = new Set<number>();
    const what = new Uint32Array(entities.length * 2);
    const rects = new Float32Array(entities.length * 4);
    for (const [index, entity] of entities.entries()) {
      const media = entity.mediaSource;
      const { width, height } = entity.originalSize;
      let asset: number | undefined;
      if (media.type === MediaType.video) {
        asset = engine.addAsset(width, height, { opaque: true, video: true });
        host.setAsset(asset, { kind: "video", video: media.videoElement });
        this.#assets.push(asset);
        this.#videos.push({ entity, asset });
      } else if (media.type === MediaType.image) {
        asset = assets.get(media.asset);
        if (asset === undefined) {
          const opaque = media.asset.alphaMode === "none";
          asset = engine.addAsset(width, height, { opaque, video: false });
          host.setAsset(asset, { kind: "image", image: media.asset.imageBitmap, opaque });
          this.#assets.push(asset);
          assets.set(media.asset, asset);
        }
      } else {
        throw new Error(`The Blood renderer has no ${media.type} yet`);
      }
      let shaderLooks = looks.get(entity.shaderParams);
      if (!shaderLooks) looks.set(entity.shaderParams, (shaderLooks = new Map()));
      let look = shaderLooks.get(entity.shaderType);
      if (look === undefined) {
        look = engine.look(encodeLook(entity.shaderType, entity.shaderParams));
        shaderLooks.set(entity.shaderType, look);
      }
      // Videos and images run one look on different pipelines.
      const use = look * 2 + Number(media.type === MediaType.video);
      if (!prepared.has(use)) {
        prepared.add(use);
        this.#prepare(entity, host);
      }
      what.set([asset, look], index * 2);
      rects.set(
        [entity.position.x, entity.position.y, entity.size.width, entity.size.height],
        index * 4,
      );
      entity.textureDirty = false;
    }
    const first = engine.add(what, rects);
    for (const [index, entity] of entities.entries()) this.#ids.set(entity.id, first + index);
  }

  /** Start compiling what an entity's look runs. */
  #prepare({ shaderType, shaderParams, mediaSource }: ShaderCanvasEntity, host: WebGpuHost): void {
    if (shaderParams.showOriginal) return;
    const variant = effectVariant(encodeLook(shaderType, shaderParams), shaderParams);
    const video = mediaSource.type === MediaType.video;
    void host.prepare(variant, { video, passes: needsPasses(shaderParams) });
  }

  removeEntityTexture(entityId: string): void {
    const id = this.#ids.get(entityId);
    if (id !== undefined) this.#engine?.forget(id);
  }

  /** The app's progressive blur isn't ported: scenarios that need it can't run here. */
  setWlurOverlay(overlay: unknown): void {
    if (overlay) throw new Error("The Blood renderer has no progressive blur yet");
  }

  async waitForGPU(): Promise<void> {
    await this.#device?.queue.onSubmittedWorkDone();
  }

  getFrameStats() {
    return {
      renderTime: this.#renderTime,
      entityCount: this.#engine?.count ?? 0,
      renderedCount: this.#last?.instances ?? 0,
      phases: undefined,
    };
  }

  getResourceStats(): BenchResourceStats {
    const host = this.#host?.stats;
    const last = this.#last;
    const atlasBytes = host?.atlasBytes ?? 0;
    const textureBytes = last?.textureBytes ?? 0;
    return {
      entityTextures: {
        budgetBytes: config.rendering.entityTextureBudgetBytes,
        residentBytes: atlasBytes + textureBytes,
        sourceBytes: textureBytes,
        processedBytes: atlasBytes,
        sourceTextureCount: 0,
        processedTextureCount: last?.materials ?? 0,
        sourceTextureAllocations: host?.sourceAllocations ?? 0,
        processedTextureAllocations: this.#processed,
        sourceUploads: host?.uploads ?? 0,
        continuousTexels: 0,
        continuousTexelsProcessed: 0,
        externalTextureImports: host?.videoImports ?? 0,
        evictions: this.#evictions,
      },
      processingTextures: {
        budgetBytes: config.rendering.processingTextureBudgetBytes,
        residentBytes: host?.scratchBytes ?? 0,
        entryCount: 0,
        evictions: 0,
      },
      texturePool: {
        budgetBytes: config.rendering.texturePoolBudgetBytes,
        residentBytes: 0,
        textureCount: 0,
      },
      composition: {
        fullSceneBatchRebuilds: 0,
        fullSceneBatchUploadBytes: 0,
        normalInstanceUploadBytes: host?.instanceBytes ?? 0,
        occlusionPasses: 0,
        opacityProofs: 0,
        opacityBufferBytes: 0,
        layerTextureBytes: 0,
        externalBindGroupCreations: 0,
        sharpRestorePasses: 0,
        sharpRestoreCopiedPixels: 0,
        sharpRestoreDrawnItems: 0,
      },
    };
  }
}

function gridLook(zoom: number, dpr: number): GridLook {
  const grid = config.rendering.grid.default;
  // The shader's zoom is in device pixels, so its spacing stays in world units.
  const { fineGridSize, fadeFactor } = calculateGridLevel(grid.gridSize, zoom);
  return {
    fineGridSize,
    fadeFactor,
    dotSize: grid.dotSize * dpr,
    backgroundColor: grid.backgroundColor,
    dotColor: grid.dotColor,
  };
}
