import { config } from "#config";
import { isErrorDiffusion, ShaderType } from "#types/canvas.ts";
import type { MediaAlphaMode, RGBA } from "#types/canvas.ts";
import { AlphaMaskPass } from "./alpha-mask-pass.ts";
import { CopyAlpha, CopyPass } from "./copy-pass.ts";
import type {
  EffectRenderEntity,
  EffectShaderSettings,
  ShaderOutputRegion,
} from "./effect-render-entity.ts";
import type { GpuColorConfig } from "./gpu-color-space.ts";
import { ProcessingPipeline } from "./processing-pipeline.ts";
import { AsciiShader } from "./shaders/ascii-shader.ts";
import { BlobsShader } from "./shaders/blobs-shader.ts";
import { DitheringShader } from "./shaders/dithering-shader.ts";
import { GlassShader } from "./shaders/glass-shader.ts";
import { GlitchShader } from "./shaders/glitch-shader.ts";
import { HalftoneShader } from "./shaders/halftone-shader.ts";
import { MeltShader } from "./shaders/melt-shader.ts";
import type { ShaderContext } from "./shaders/shader-pass.ts";
import type { ExternalTextureSource } from "./shaders/shader-pass.ts";
import { ShaderRegistry } from "./shaders/shader-registry.ts";
import { TexturePool } from "./texture-pool.ts";

export interface EntityShaderRuntimeOptions {
  device: GPUDevice;
  colorConfig: GpuColorConfig;
  texturePool: TexturePool | null;
  onEntityError?: ((entityId: string, error: string) => void) | undefined;
}

export type EntityShaderSource =
  | { kind: "texture"; texture: GPUTexture }
  | ({ kind: "external" } & ExternalTextureSource);

export class EntityShaderRuntime {
  #device: GPUDevice;
  #colorConfig: GpuColorConfig;
  #texturePool: TexturePool | null;
  #shaderRegistry = new ShaderRegistry();
  /** The same effects, writing straight to finished images in the output format. */
  #outputShaderRegistry: ShaderRegistry | null = null;
  #outputTexturePool: TexturePool | null = null;
  #outputAlphaMaskPass: AlphaMaskPass | null = null;
  #processingPipeline: ProcessingPipeline;
  #passthroughCopyPass: CopyPass;
  #alphaMaskPass: AlphaMaskPass;
  #sampler: GPUSampler;
  #uniformData = new ArrayBuffer(config.rendering.ditheringUniformSize);
  #floatView = new Float32Array(this.#uniformData);
  #uintView = new Uint32Array(this.#uniformData);
  #sortedPaletteCache: { original: readonly RGBA[]; reversed: boolean; sorted: RGBA[] } | null =
    null;
  #pendingTextureReleases: Array<{
    texture: GPUTexture;
    width: number;
    height: number;
    usage: GPUTextureUsageFlags;
  }> = [];
  #shaderContext: ShaderContext;
  #initialized = false;
  #onEntityError: ((entityId: string, error: string) => void) | undefined;

  constructor(options: EntityShaderRuntimeOptions) {
    this.#device = options.device;
    this.#colorConfig = options.colorConfig;
    this.#texturePool = options.texturePool;
    this.#onEntityError = options.onEntityError;
    this.#sampler = this.#device.createSampler({
      label: "Entity shader sampler",
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    });
    this.#shaderContext = {
      device: this.#device,
      uniformData: this.#uniformData,
      floatView: this.#floatView,
      uintView: this.#uintView,
      sampler: this.#sampler,
      sortedPaletteCache: this.#sortedPaletteCache,
      texturePool: this.#texturePool,
      releaseTexture: (texture, width, height, usage) => {
        this.#releaseTexture(texture, width, height, usage);
      },
      intermediateFormat: this.#colorConfig.intermediateFormat,
      supportsP3: this.#colorConfig.supportsP3,
      supportsImmediates: supportsShaderImmediates(),
    };
    this.#processingPipeline = new ProcessingPipeline(
      this.#device,
      this.#colorConfig.intermediateFormat,
      this.#colorConfig.supportsP3,
      config.rendering.processingTextureBudgetBytes,
      this.#outputFormat,
    );
    this.#passthroughCopyPass = new CopyPass(
      this.#device,
      this.#colorConfig.intermediateFormat,
      CopyAlpha.premultiply,
    );
    this.#alphaMaskPass = new AlphaMaskPass(this.#device, this.#colorConfig.intermediateFormat);
    if (this.#outputFormat !== this.#colorConfig.intermediateFormat) {
      this.#outputShaderRegistry = new ShaderRegistry();
      this.#outputTexturePool = new TexturePool(this.#device, this.#outputFormat);
      this.#outputAlphaMaskPass = new AlphaMaskPass(this.#device, this.#outputFormat);
    }
  }

  get #outputFormat(): GPUTextureFormat {
    return this.#colorConfig.outputFormat ?? this.#colorConfig.intermediateFormat;
  }

  #registryFor(texture: GPUTexture): ShaderRegistry {
    return this.#outputShaderRegistry && texture.format === this.#outputFormat
      ? this.#outputShaderRegistry
      : this.#shaderRegistry;
  }

  get passthroughCopyPass(): CopyPass {
    return this.#passthroughCopyPass;
  }

  get processingPipeline(): ProcessingPipeline {
    return this.#processingPipeline;
  }

  async initialize(): Promise<void> {
    if (this.#initialized) return;

    await this.#registerShaders(this.#shaderRegistry, this.#shaderContext);
    if (this.#outputShaderRegistry) {
      const pool = this.#outputTexturePool!;
      await this.#registerShaders(this.#outputShaderRegistry, {
        ...this.#shaderContext,
        intermediateFormat: this.#outputFormat,
        texturePool: pool,
        releaseTexture: (texture, width, height, usage) =>
          pool.release(texture, width, height, usage),
      });
    }
    this.#processingPipeline.initialize();
    this.#initialized = true;
  }

  async #registerShaders(registry: ShaderRegistry, context: ShaderContext): Promise<void> {
    const asciiShader = new AsciiShader(context);
    asciiShader.onEntityError = this.#onEntityError;
    const shaders = [
      [ShaderType.halftone, new HalftoneShader(context)] as const,
      [ShaderType.print, new HalftoneShader(context)] as const,
      [ShaderType.blobs, new BlobsShader(context)] as const,
      [ShaderType.melt, new MeltShader(context)] as const,
      [ShaderType.glass, new GlassShader(context)] as const,
      [ShaderType.glitch, new GlitchShader(context)] as const,
      [ShaderType.ascii, asciiShader] as const,
      [ShaderType.dithering, new DitheringShader(context)] as const,
    ];

    await Promise.all(
      shaders.map(async ([type, pass]) => {
        await pass.initialize();
        registry.register(type, pass);
      }),
    );
  }

  encode(params: {
    entity: EffectRenderEntity;
    source: EntityShaderSource;
    outputTexture: GPUTexture;
    encoder: GPUCommandEncoder;
    width: number;
    height: number;
    respectShowOriginal: boolean;
    sourceAlphaMode?: MediaAlphaMode | undefined;
    /** The part of the output that shows; passes may skip the rest. */
    outputRegion?: ShaderOutputRegion | null | undefined;
  }): void {
    const { entity, source, outputTexture, encoder, width, height } = params;

    if (params.respectShowOriginal && entity.shaderParams.showOriginal) {
      if (source.kind === "external") return;
      const sourceTexture = source.texture;
      this.#passthroughCopyPass.encode(encoder, sourceTexture, outputTexture);
      return;
    }

    const applySourceAlphaMask = shouldApplySourceAlphaMask(entity, params.sourceAlphaMode);
    const needsBlur = this.#processingPipeline.needsBlur(entity);
    const needsAdjustments = this.#processingPipeline.needsAdjustments(entity);
    const postProcessEnabled = entity.shaderParams.postProcess?.enabled ?? false;
    // Post-processing reads neighbours of each pixel, so it needs the whole effect output.
    const outputRegion = postProcessEnabled ? null : (params.outputRegion ?? null);
    const preProcessUsage =
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.COPY_SRC;

    let shaderSource = source;
    let blurOutputTexture: GPUTexture | null = null;
    let adjustmentsOutputTexture: GPUTexture | null = null;

    if (needsBlur) {
      blurOutputTexture = this.#acquireTexture(
        width,
        height,
        preProcessUsage,
        "Blur output texture",
      );
      if (source.kind === "external") {
        this.#processingPipeline.applyBlurExternal(entity, source, blurOutputTexture, encoder);
      } else {
        this.#processingPipeline.applyBlur(entity, source.texture, blurOutputTexture, encoder);
      }
      shaderSource = { kind: "texture", texture: blurOutputTexture };
    }

    if (needsAdjustments) {
      adjustmentsOutputTexture = this.#acquireTexture(
        width,
        height,
        preProcessUsage,
        "Adjustments output texture",
      );
      if (shaderSource.kind === "external") {
        this.#processingPipeline.applyAdjustmentsExternal(
          entity,
          shaderSource,
          adjustmentsOutputTexture,
          encoder,
        );
      } else {
        this.#processingPipeline.applyAdjustments(
          entity,
          shaderSource.texture,
          adjustmentsOutputTexture,
          encoder,
        );
      }
      shaderSource = { kind: "texture", texture: adjustmentsOutputTexture };
    }

    const postProcessUsage =
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.COPY_DST;
    const alphaMaskUsage =
      GPUTextureUsage.TEXTURE_BINDING |
      GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.COPY_DST;
    let pipelineOutputTexture = outputTexture;
    let alphaMaskIntermediateTexture: GPUTexture | null = null;
    let postProcessIntermediateTexture: GPUTexture | null = null;
    // An 8-bit output would round the effect before post-processing works on it.
    const reuseOutputTextureForPostProcessSource =
      postProcessEnabled && applySourceAlphaMask && !this.#outputShaderRegistry;

    if (applySourceAlphaMask) {
      alphaMaskIntermediateTexture = this.#acquireTexture(
        width,
        height,
        alphaMaskUsage,
        "Alpha mask intermediate texture",
      );
      pipelineOutputTexture = alphaMaskIntermediateTexture;
    }

    let mainShaderOutputTexture = pipelineOutputTexture;
    if (postProcessEnabled) {
      if (reuseOutputTextureForPostProcessSource) {
        mainShaderOutputTexture = outputTexture;
      } else {
        postProcessIntermediateTexture = this.#acquireTexture(
          width,
          height,
          postProcessUsage,
          "Post-process intermediate texture",
        );
        mainShaderOutputTexture = postProcessIntermediateTexture;
      }
    }

    if (shaderSource.kind === "external") {
      this.#registryFor(mainShaderOutputTexture).applyShaderExternal(
        entity,
        shaderSource,
        mainShaderOutputTexture,
        encoder,
        outputRegion,
      );
    } else {
      this.#registryFor(mainShaderOutputTexture).applyShader(
        entity,
        shaderSource.texture,
        mainShaderOutputTexture,
        encoder,
        outputRegion,
      );
    }

    if (blurOutputTexture) {
      this.#releaseTexture(blurOutputTexture, width, height, preProcessUsage);
    }
    if (adjustmentsOutputTexture) {
      this.#releaseTexture(adjustmentsOutputTexture, width, height, preProcessUsage);
    }

    if (postProcessEnabled) {
      this.#processingPipeline.applyPostProcessing(
        entity,
        mainShaderOutputTexture,
        pipelineOutputTexture,
        encoder,
      );
    }

    if (postProcessIntermediateTexture) {
      this.#releaseTexture(postProcessIntermediateTexture, width, height, postProcessUsage);
    }

    if (alphaMaskIntermediateTexture) {
      const alphaMaskPass =
        this.#outputAlphaMaskPass && outputTexture.format === this.#outputFormat
          ? this.#outputAlphaMaskPass
          : this.#alphaMaskPass;
      alphaMaskPass.encode(
        encoder,
        alphaMaskIntermediateTexture,
        source,
        outputTexture,
        outputRegion,
      );
      this.#releaseTexture(alphaMaskIntermediateTexture, width, height, alphaMaskUsage);
    }
  }

  #acquireTexture(
    width: number,
    height: number,
    usage: GPUTextureUsageFlags,
    label: string,
  ): GPUTexture {
    if (this.#texturePool) return this.#texturePool.acquire(width, height, usage, label);
    return this.#device.createTexture({
      label,
      size: [width, height],
      format: this.#colorConfig.intermediateFormat,
      usage,
    });
  }

  #releaseTexture(
    texture: GPUTexture,
    width: number,
    height: number,
    usage: GPUTextureUsageFlags,
  ): void {
    // Passes are encoded in order, so pooled scratch can be reused by a later pass in the
    // same command buffer once the final read/copy using this texture has been encoded.
    if (this.#texturePool) {
      this.#texturePool.release(texture, width, height, usage);
      return;
    }
    this.#pendingTextureReleases.push({ texture, width, height, usage });
  }

  flushTextureReleases(): void {
    this.#texturePool?.commitSubmitted();
    for (const release of this.#pendingTextureReleases) {
      release.texture.destroy();
    }
    this.#pendingTextureReleases = [];
  }

  needsContinuousRender(entity: EffectShaderSettings): boolean {
    return this.#shaderRegistry.get(entity.shaderType)?.needsContinuousRender(entity) ?? false;
  }

  beginFrame(): void {
    this.#shaderRegistry.beginFrame();
    this.#outputShaderRegistry?.beginFrame();
    // The last frame's commands were submitted by now.
    this.#outputTexturePool?.nextFrame();
    this.#processingPipeline.beginFrame();
  }

  removeEntity(entityId: string): void {
    this.#shaderRegistry.removeEntity(entityId);
    this.#outputShaderRegistry?.removeEntity(entityId);
    this.#processingPipeline.removeEntity(entityId);
  }

  endFrame(): void {
    this.#processingPipeline.endFrame();
  }

  removeGlassEntity(entityId: string): void {
    this.#shaderRegistry.get(ShaderType.glass)?.removeEntity(entityId);
    this.#outputShaderRegistry?.get(ShaderType.glass)?.removeEntity(entityId);
  }

  destroy(): void {
    this.flushTextureReleases();
    this.#passthroughCopyPass.destroy();
    this.#shaderRegistry.destroy();
    this.#outputShaderRegistry?.destroy();
    this.#outputTexturePool?.destroy();
    this.#processingPipeline.destroy();
  }
}

function supportsShaderImmediates(): boolean {
  if (shaderImmediatesDisabledByLocation()) return false;
  return globalThis.navigator.gpu?.wgslLanguageFeatures?.has("immediate_address_space") ?? false;
}

function shaderImmediatesDisabledByLocation(): boolean {
  const search = globalThis.location?.search;
  if (!search) return false;
  return new URLSearchParams(search).get("shaderImmediates") === "0";
}

function shouldApplySourceAlphaMask(
  entity: EffectRenderEntity,
  sourceAlphaMode: MediaAlphaMode | undefined,
): boolean {
  if (sourceAlphaMode === "none") {
    return false;
  }

  if (entity.shaderType !== ShaderType.dithering) return true;

  const ditheringKind = entity.shaderParams.dithering?.kind;
  return ditheringKind ? !isErrorDiffusion(ditheringKind) : true;
}
