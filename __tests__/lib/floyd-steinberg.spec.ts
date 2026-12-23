import { describe, expect, test } from "vitest";
import { floydSteinbergDither } from "#lib/floyd-steinberg.ts";

type Color = [number, number, number];

function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >> 16) & 255;
  };
}

function nearest(palette: Color[], color: readonly number[]): Color {
  let best = palette[0]!;
  let min = Infinity;
  for (const candidate of palette) {
    const dist = candidate.reduce((sum, value, axis) => sum + (value - color[axis]!) ** 2, 0);
    if (dist < min) {
      min = dist;
      best = candidate;
    }
  }
  return best;
}

/** The textbook algorithm, comparing each pixel with the whole palette. */
function ditherReference(rgba: Uint8ClampedArray, width: number, height: number, palette: Color[]) {
  const weights = [
    [1, 0, 7],
    [-1, 1, 3],
    [0, 1, 5],
    [1, 1, 1],
  ] as const;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      const old = [...rgba.subarray(at, at + 3)];
      const color = nearest(palette, old);
      rgba.set(color, at);
      for (const [dx, dy, weight] of weights) {
        if (x + dx < 0 || x + dx >= width || y + dy >= height) continue;
        const to = ((y + dy) * width + x + dx) * 4;
        for (let axis = 0; axis < 3; axis++) {
          const value = rgba[to + axis]! + ((old[axis]! - color[axis]!) * weight) / 16;
          rgba[to + axis] = Math.round(Math.max(0, value));
        }
      }
    }
  }
}

describe("floydSteinbergDither", () => {
  test.each([1, 2, 16, 128, 256])("matches a full palette search with %i colors", (count) => {
    const random = createRandom(count);
    const palette = Array.from({ length: count }, (): Color => [random(), random(), random()]);
    const width = 61;
    const height = 47;
    const pixels = Uint8ClampedArray.from({ length: width * height * 4 }, random);
    const expected = pixels.slice();

    floydSteinbergDither(pixels, width, height, palette);
    ditherReference(expected, width, height, palette);

    expect(Buffer.compare(Buffer.from(pixels), Buffer.from(expected))).toBe(0);
  });
});
