import {
  AsciiKind,
  DitheringKind,
  GlassKind,
  GlitchKind,
  ShaderType,
  Shape,
  type ShaderParams,
} from "#types/canvas.ts";

/** Numbers in a look: `LOOK_LEN` in `wasm/root.blood`. */
const LOOK_LENGTH = 55;

const SHADERS: Partial<Record<ShaderType, number>> = {
  [ShaderType.halftone]: 0,
  [ShaderType.blobs]: 1,
  [ShaderType.melt]: 2,
  [ShaderType.dithering]: 3,
  [ShaderType.ascii]: 4,
  [ShaderType.glass]: 5,
  [ShaderType.glitch]: 6,
};
const SHAPES: Record<Shape, number> = { [Shape.circle]: 0, [Shape.square]: 1, [Shape.rect_v]: 2 };
const DITHERS: Partial<Record<DitheringKind, number>> = {
  [DitheringKind.bayer2x2]: 0,
  [DitheringKind.bayer4x4]: 1,
  [DitheringKind.bayer8x8]: 2,
  [DitheringKind.whiteNoise]: 3,
  [DitheringKind.blueNoise]: 4,
};
const ASCII: Record<AsciiKind, number> = {
  [AsciiKind.standard]: 0,
  [AsciiKind.extended]: 1,
  [AsciiKind.binary]: 2,
  [AsciiKind.minimal]: 3,
};
const GLASSES: Record<GlassKind, number> = {
  [GlassKind.fluted]: 0,
  [GlassKind.frostedVoronoi]: 1,
  [GlassKind.flowing]: 2,
};
const GLITCHES: Record<GlitchKind, number> = {
  [GlitchKind.channelShift]: 0,
  [GlitchKind.scanline]: 1,
  [GlitchKind.blockCorrupt]: 2,
  [GlitchKind.pixelSmear]: 3,
};

function ported(table: Partial<Record<string, number>>, name: string): number {
  const code = table[name];
  if (code === undefined) throw new Error(`The Blood renderer has no "${name}" yet`);
  return code;
}

/** An entity's shader and parameters as the numbers `read_look` in `wasm/root.blood` reads. */
export function encodeLook(shader: ShaderType, params: ShaderParams): Float32Array {
  const { ascii, blobs, dithering, glass, glitch, postProcess, adjustments } = params;
  const colors = (params.palette?.colors ?? [params.background, params.color]).slice(0, 16);
  if (!params.showOriginal && colors.some(([, , , alpha]) => alpha < 1)) {
    throw new Error("The Blood renderer has no translucent palette colors yet");
  }
  // Kinds only matter to the shader they belong to.
  const ditherKind =
    shader === ShaderType.dithering && !params.showOriginal
      ? ported(DITHERS, dithering?.kind ?? DitheringKind.bayer8x8)
      : 2;
  const look = new Float32Array(LOOK_LENGTH);
  look.set([
    params.showOriginal ? (SHADERS[shader] ?? 0) : ported(SHADERS, shader),
    params.size,
    SHAPES[params.shape],
    params.scale,
    params.intensity,
    Number(params.preserveColors),
    Number(params.reversePalette),
    Number(params.showOriginal),
    blobs?.eagerness ?? 0.5,
    ditherKind,
    ASCII[ascii?.kind ?? AsciiKind.standard],
    Number(ascii?.invert ?? false),
    GLASSES[glass?.kind ?? GlassKind.frostedVoronoi],
    glass?.angle ?? 0,
    glass?.caustic ?? 1,
    glass?.frostiness ?? 0.8,
    glass?.highlight ?? 0.1,
    glass?.dispersion ?? 0.6,
    glass?.flow ?? 0.5,
    GLITCHES[glitch?.kind ?? GlitchKind.channelShift],
    glitch?.angle ?? 0,
    adjustments?.brightness ?? 0.5,
    adjustments?.contrast ?? 0.5,
    adjustments?.saturation ?? 0.5,
    adjustments?.blur ?? 0,
    Number(postProcess?.enabled ?? false),
    Number(postProcess?.grain?.enabled ?? false),
    postProcess?.grain?.size ?? 1,
    postProcess?.grain?.intensity ?? 0,
    Number(postProcess?.bloom?.enabled ?? false),
    postProcess?.bloom?.threshold ?? 0.5,
    postProcess?.bloom?.intensity ?? 0,
    postProcess?.bloom?.filterRadius ?? 21,
    postProcess?.bloom?.softness ?? 0.1,
    Number(postProcess?.chromaticAberration?.enabled ?? false),
    postProcess?.chromaticAberration?.offset ?? 0,
    Number(params.timeAutoPlay !== false),
    params.timeAutoPlay === false ? (params.time ?? 0) : 0,
    colors.length,
    ...colors.map(([r, g, b]) => (byte(r) << 16) | (byte(g) << 8) | byte(b)),
  ]);
  return look;
}

/** The effect pass a look runs, as Blood numbers them: `effect * 8 + kind`. */
export function effectVariant(look: Float32Array, params: ShaderParams): number {
  const [shader = 0] = look;
  // Where `look` keeps the kinds of the shaders that have them.
  const kindAt: Partial<Record<number, number>> = { 3: 9, 4: 10, 5: 12, 6: 19 };
  const at = kindAt[shader];
  const kind = at === undefined ? 0 : (look[at] ?? 0);
  return (params.showOriginal ? 0 : shader + 1) * 8 + kind;
}

/** Whether a look takes more than its effect pass. */
export function needsPasses({ showOriginal, adjustments, postProcess }: ShaderParams): boolean {
  if (showOriginal) return false;
  const { brightness = 0.5, contrast = 0.5, saturation = 0.5, blur = 0 } = adjustments ?? {};
  const adjusted = brightness !== 0.5 || contrast !== 0.5 || saturation !== 0.5 || blur > 0;
  return adjusted || (postProcess?.enabled ?? false);
}

function byte(value: number): number {
  return Math.round(Math.min(1, Math.max(0, value)) * 255);
}
