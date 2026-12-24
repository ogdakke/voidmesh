import { quantize } from "gifenc";
import { describe, expect, test } from "vitest";
import { quantizeColors } from "#lib/gif-palette.ts";

function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >> 16) & 255;
  };
}

function fill(pixelCount: number, color: (pixel: number) => readonly number[]): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(pixelCount * 4);
  for (let pixel = 0; pixel < pixelCount; pixel++) pixels.set([...color(pixel), 255], pixel * 4);
  return pixels;
}

const random = createRandom(7);
const images = {
  noise: fill(4096, () => [random(), random(), random()]),
  gradient: fill(4096, (pixel) => [(pixel % 64) * 4, (pixel >> 6) * 4, 255 - (pixel % 64) * 2]),
  "a few colors": fill(
    1024,
    (pixel) =>
      [
        [255, 0, 0],
        [0, 0, 0],
        [10, 200, 90],
      ][pixel % 3]!,
  ),
  "one color": fill(16, () => [12, 34, 56]),
};

describe("quantizeColors", () => {
  test.each(Object.keys(images) as (keyof typeof images)[])(
    "gives gifenc's palette for %s",
    (name) => {
      const pixels = images[name];
      // 256 colors weigh the bins by root, 2 by pixel count.
      for (const maxColors of [2, 16, 128, 256]) {
        expect(quantizeColors([pixels], maxColors)).toEqual(quantize(pixels, maxColors));
      }
    },
  );

  test("counts the colors of every frame", () => {
    const frames = [images.noise, images.gradient];
    const joined = new Uint8ClampedArray(images.noise.length + images.gradient.length);
    joined.set(images.noise);
    joined.set(images.gradient, images.noise.length);

    expect(quantizeColors(frames, 128)).toEqual(quantize(joined, 128));
  });
});
