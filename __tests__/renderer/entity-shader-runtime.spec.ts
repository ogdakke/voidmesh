import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { ShaderType } from "#types/canvas.ts";
import type { ShaderParams } from "#types/canvas.ts";
import type { EffectRenderEntity } from "#renderer/effect-render-entity.ts";
import { createTestEntity } from "../helpers/test-entity.ts";

// Tests share workers (isolate: false), and other files mock the runtime: load the real one.
vi.doUnmock("#renderer/entity-shader-runtime.ts");
vi.resetModules();
const { EntityShaderRuntime } = await import("#renderer/entity-shader-runtime.ts");

interface Draw {
  written: GPUTextureFormat;
  pipeline: GPUTextureFormat;
}

describe("EntityShaderRuntime output formats", () => {
  beforeAll(() => {
    // The ASCII atlas isn't drawn here.
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockRejectedValue(new Error("No atlas in tests")));
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("GPUShaderStage", { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal("GPUBufferUsage", { UNIFORM: 1, COPY_DST: 2, STORAGE: 4 });
    vi.stubGlobal("GPUTextureUsage", {
      TEXTURE_BINDING: 1,
      COPY_DST: 2,
      COPY_SRC: 4,
      RENDER_ATTACHMENT: 8,
      STORAGE_BINDING: 16,
    });
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test.each<["rgba8unorm" | "rgba16float", string, boolean, boolean]>([
    ["rgba8unorm", "effect", false, false],
    ["rgba8unorm", "effect + alpha mask", false, true],
    ["rgba8unorm", "effect + post-processing", true, false],
    ["rgba8unorm", "effect + post-processing + alpha mask", true, true],
    ["rgba16float", "effect + post-processing + alpha mask", true, true],
  ])("rounds only the last pass when writing %s (%s)", async (format, _name, post, mask) => {
    const draws: Draw[] = [];
    const runtime = createRuntime(createDevice());
    await runtime.initialize();

    runtime.beginFrame();
    runtime.encode({
      entity: createHalftoneEntity(post),
      source: { kind: "texture", texture: createTexture("rgba8unorm") },
      outputTexture: createTexture(format),
      encoder: createEncoder(draws),
      width: 64,
      height: 64,
      respectShowOriginal: true,
      sourceAlphaMode: mask ? undefined : "none",
    });

    expect(draws).toHaveLength(1 + Number(post) + Number(mask));
    for (const draw of draws) expect(draw.pipeline).toBe(draw.written);
    expect(draws.at(-1)!.written).toBe(format);
    for (const draw of draws.slice(0, -1)) expect(draw.written).toBe("rgba16float");
  });

  test("builds intermediate-format effect pipelines on first use, once", async () => {
    const device = createDevice();
    const createRenderPipeline = vi.spyOn(device, "createRenderPipeline");
    const effectPipelines = () =>
      createRenderPipeline.mock.calls
        .filter(([{ label }]) => label === "HalftoneShader pipeline")
        .map(([{ fragment }]) => Array.from(fragment!.targets)[0]!.format);
    const runtime = createRuntime(device);
    await runtime.initialize();
    // Halftone and print each have a pass.
    expect(effectPipelines()).toEqual(["rgba8unorm", "rgba8unorm"]);

    const entity = createHalftoneEntity(false);
    for (let frame = 0; frame < 2; frame++) {
      runtime.beginFrame();
      runtime.encode({
        entity,
        source: { kind: "texture", texture: createTexture("rgba8unorm") },
        outputTexture: createTexture("rgba8unorm"),
        encoder: createEncoder([]),
        width: 64,
        height: 64,
        respectShowOriginal: true,
      });
    }
    expect(effectPipelines()).toEqual(["rgba8unorm", "rgba8unorm", "rgba16float"]);
  });
});

function createHalftoneEntity(postProcessEnabled: boolean): EffectRenderEntity {
  const entity = createTestEntity();
  const postProcess = {
    ...entity.shaderParams.postProcess,
    bloom: { ...entity.shaderParams.postProcess?.bloom, enabled: false },
    enabled: postProcessEnabled,
  };
  return {
    ...entity,
    pixelScale: 1,
    shaderType: ShaderType.halftone,
    shaderParams: { ...entity.shaderParams, postProcess } as ShaderParams,
  };
}

function createRuntime(device: GPUDevice) {
  return new EntityShaderRuntime({
    device,
    colorConfig: {
      supportsP3: false,
      canvasFormat: "bgra8unorm",
      canvasColorSpace: "srgb",
      intermediateFormat: "rgba16float",
      textureColorSpace: "srgb",
    },
    texturePool: null,
    outputFormat: "rgba8unorm",
  });
}

type FormatHolder = { format: GPUTextureFormat };

function createTexture(format: GPUTextureFormat, width = 64, height = 64): GPUTexture {
  return {
    format,
    width,
    height,
    createView: () => ({ format }),
    destroy: vi.fn<() => void>(),
  } as unknown as GPUTexture;
}

function createDevice(): GPUDevice {
  const createPipeline = (descriptor: GPURenderPipelineDescriptor) => ({
    format: Array.from(descriptor.fragment!.targets)[0]!.format,
  });
  return {
    limits: {},
    queue: { writeBuffer: vi.fn<GPUQueue["writeBuffer"]>() },
    createSampler: () => ({}),
    createBindGroupLayout: () => ({}),
    createPipelineLayout: () => ({}),
    createBindGroup: () => ({}),
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createBuffer: () => ({ destroy: vi.fn<() => void>() }),
    createRenderPipeline: createPipeline,
    createRenderPipelineAsync: async (descriptor: GPURenderPipelineDescriptor) =>
      createPipeline(descriptor),
    createComputePipeline: () => ({}),
    createComputePipelineAsync: async () => ({}),
    createTexture: ({ format, size }: GPUTextureDescriptor) =>
      createTexture(format, ...(size as [number, number])),
    pushErrorScope: vi.fn<GPUDevice["pushErrorScope"]>(),
    popErrorScope: async () => null,
  } as unknown as GPUDevice;
}

function createEncoder(draws: Draw[]): GPUCommandEncoder {
  return {
    beginRenderPass(descriptor: GPURenderPassDescriptor) {
      const { view } = Array.from(descriptor.colorAttachments)[0]!;
      let pipeline: GPUTextureFormat;
      return {
        setPipeline: (next: unknown) => {
          pipeline = (next as FormatHolder).format;
        },
        setBindGroup: vi.fn<() => void>(),
        setScissorRect: vi.fn<() => void>(),
        draw: () =>
          draws.push({
            written: (view as unknown as FormatHolder).format,
            pipeline,
          }),
        end: vi.fn<() => void>(),
      };
    },
  } as unknown as GPUCommandEncoder;
}
