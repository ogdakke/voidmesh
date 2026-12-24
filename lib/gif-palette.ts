/**
 * Palette for a GIF: colors are binned, then the two closest bins are merged until few enough
 * are left.
 *
 * This is gifenc's `quantize` with the bins in typed arrays instead of objects, which is about twice
 * as fast. The palette is the same.
 *
 * Adapted from gifenc, after PnnQuant.js, Copyright (C) 2004-2019 Mark Tyler and Dmitry Groshev,
 * Copyright (c) 2018-2021 Miller Cy Chan. gifenc's license:
 *
 * The MIT License (MIT)
 * Copyright (c) 2017 Matt DesLauriers
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
 * EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
 * MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
 * IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
 * DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE
 * OR OTHER DEALINGS IN THE SOFTWARE.
 */

export type GifPalette = [number, number, number][];

const BIN_COUNT = 65536;
/** Merge step of a bin that was merged into another. */
const DELETED = BIN_COUNT - 1;
/** With more bins than this per squared palette size, bins weigh by their pixels, not the root. */
const MIN_ROOT_RATIO = 0.022;

export function quantizeColors(
  frames: readonly Uint8ClampedArray[],
  maxColors: number,
): GifPalette {
  const bins = new ColorBins(frames, maxColors);
  const heap = new ErrorHeap(bins.error);
  for (let bin = 0; bin < bins.count; bin++) {
    bins.findNearest(bin);
    heap.push(bin);
  }

  const checkedAt = new Uint32Array(BIN_COUNT);
  const mergedAt = new Uint32Array(BIN_COUNT);
  const merges = bins.count - maxColors;
  for (let step = 0; step < merges;) {
    const bin = heap.top;
    const nearest = bins.nearest[bin]!;
    if (mergedAt[bin] === DELETED) {
      heap.removeTop();
    } else if (checkedAt[bin]! < mergedAt[bin]! || checkedAt[bin]! < mergedAt[nearest]!) {
      // The bin or its nearest one has changed since.
      bins.findNearest(bin);
      checkedAt[bin] = step;
      heap.sinkTop();
    } else {
      bins.merge(bin, nearest);
      step++;
      mergedAt[bin] = step;
      mergedAt[nearest] = DELETED;
    }
  }
  return bins.toPalette();
}

/** Mean color and weight of each bin, in a linked list that merged bins leave. */
class ColorBins {
  readonly count: number;
  readonly nearest = new Uint32Array(BIN_COUNT);
  /** What merging a bin with its nearest one costs. */
  readonly error = new Float64Array(BIN_COUNT);
  readonly #red = new Float64Array(BIN_COUNT);
  readonly #green = new Float64Array(BIN_COUNT);
  readonly #blue = new Float64Array(BIN_COUNT);
  readonly #weight = new Float64Array(BIN_COUNT);
  /** The next bin in the list, 0 after the last one. */
  readonly #next = new Uint32Array(BIN_COUNT);
  readonly #previous = new Uint32Array(BIN_COUNT);

  constructor(frames: readonly Uint8ClampedArray[], maxColors: number) {
    const red = this.#red;
    const green = this.#green;
    const blue = this.#blue;
    const weight = this.#weight;
    for (const pixels of frames) {
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i]!;
        const g = pixels[i + 1]!;
        const b = pixels[i + 2]!;
        // As gifenc bins them: green's top bit falls among red's.
        const bin = ((r << 8) & 0xf800) | ((g << 2) & 0x03e0) | (b >> 3);
        red[bin]! += r;
        green[bin]! += g;
        blue[bin]! += b;
        weight[bin]! += 1;
      }
    }

    let count = 0;
    for (let bin = 0; bin < BIN_COUNT; bin++) {
      const pixels = weight[bin]!;
      if (pixels === 0) continue;
      // Multiplied by the inverse, as gifenc does, so that rounding is the same.
      const scale = 1 / pixels;
      red[count] = red[bin]! * scale;
      green[count] = green[bin]! * scale;
      blue[count] = blue[bin]! * scale;
      weight[count] = pixels;
      count++;
    }
    this.count = count;

    const useRoot = maxColors ** 2 / count >= MIN_ROOT_RATIO;
    for (let bin = 0; bin < count; bin++) {
      if (useRoot) weight[bin] = Math.sqrt(weight[bin]!);
      if (bin + 1 === count) break;
      this.#next[bin] = bin + 1;
      this.#previous[bin + 1] = bin;
    }
  }

  /** Find the bin after this one in the list that is cheapest to merge with. */
  findNearest(bin: number): void {
    const red = this.#red;
    const green = this.#green;
    const blue = this.#blue;
    const weight = this.#weight;
    const next = this.#next;
    const r = red[bin]!;
    const g = green[bin]!;
    const b = blue[bin]!;
    const w = weight[bin]!;
    let nearest = 0;
    let error = Number.MAX_VALUE;
    for (let other = next[bin]!; other !== 0; other = next[other]!) {
      const otherWeight = weight[other]!;
      const factor = (w * otherWeight) / (w + otherWeight);
      if (factor >= error) continue;
      const dr = red[other]! - r;
      let cost = factor * (dr * dr);
      if (cost >= error) continue;
      const dg = green[other]! - g;
      cost += factor * (dg * dg);
      if (cost >= error) continue;
      const db = blue[other]! - b;
      cost += factor * (db * db);
      if (cost >= error) continue;
      error = cost;
      nearest = other;
    }
    this.error[bin] = error;
    this.nearest[bin] = nearest;
  }

  merge(bin: number, other: number): void {
    const a = this.#weight[bin]!;
    const b = this.#weight[other]!;
    const scale = 1 / (a + b);
    for (const channel of [this.#red, this.#green, this.#blue]) {
      channel[bin] = scale * (a * channel[bin]! + b * channel[other]!);
    }
    this.#weight[bin] = a + b;

    const next = this.#next[other]!;
    const previous = this.#previous[other]!;
    this.#next[previous] = next;
    this.#previous[next] = previous;
  }

  toPalette(): GifPalette {
    const palette = new Map<number, [number, number, number]>();
    let bin = 0;
    do {
      const r = Math.round(this.#red[bin]!);
      const g = Math.round(this.#green[bin]!);
      const b = Math.round(this.#blue[bin]!);
      const key = (r << 16) | (g << 8) | b;
      if (!palette.has(key)) palette.set(key, [r, g, b]);
      bin = this.#next[bin]!;
    } while (bin !== 0);
    return [...palette.values()];
  }
}

/** Bins by their error, the smallest at slot 1. */
class ErrorHeap {
  readonly #errors: Float64Array;
  readonly #slots = new Uint32Array(BIN_COUNT + 1);
  #size = 0;

  constructor(errors: Float64Array) {
    this.#errors = errors;
  }

  get top(): number {
    return this.#slots[1]!;
  }

  push(bin: number): void {
    const error = this.#errors[bin]!;
    let slot = ++this.#size;
    while (slot > 1) {
      const parent = this.#slots[slot >> 1]!;
      if (this.#errors[parent]! <= error) break;
      this.#slots[slot] = parent;
      slot >>= 1;
    }
    this.#slots[slot] = bin;
  }

  removeTop(): void {
    this.#slots[1] = this.#slots[this.#size--]!;
    this.sinkTop();
  }

  /** Move the top bin to its place after its error changed. */
  sinkTop(): void {
    const errors = this.#errors;
    const slots = this.#slots;
    const bin = slots[1]!;
    const error = errors[bin]!;
    let slot = 1;
    for (let child = 2; child <= this.#size; child = slot * 2) {
      if (child < this.#size && errors[slots[child]!]! > errors[slots[child + 1]!]!) child++;
      const candidate = slots[child]!;
      if (error <= errors[candidate]!) break;
      slots[slot] = candidate;
      slot = child;
    }
    slots[slot] = bin;
  }
}
