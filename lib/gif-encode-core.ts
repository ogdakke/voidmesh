import { applyPalette } from "gifenc";
import { floydSteinbergDither } from "./floyd-steinberg.ts";
import { quantizeColors, type GifPalette } from "./gif-palette.ts";

export type { GifPalette };

export function buildGifPaletteFromPixels(
  pixelFrames: readonly Uint8ClampedArray[],
  maxColors: number,
): GifPalette {
  return quantizeColors(pixelFrames, maxColors);
}

export function mapGifFrameToPalette(params: {
  pixels: Uint8ClampedArray | Uint8ClampedArray<ArrayBuffer>;
  width: number;
  height: number;
  palette: GifPalette;
  dither: boolean;
}): Uint8Array {
  const { pixels, width, height, palette, dither } = params;
  if (dither) floydSteinbergDither(pixels, width, height, palette);
  return applyPalette(pixels, palette);
}
