/**
 * Floyd-Steinberg Error-Diffusion Dithering
 *
 * Applies Floyd-Steinberg dithering on RGBA pixel data against a given palette.
 * Distributes quantization error to neighboring pixels:
 *   [*] 7/16
 *   3/16 5/16 1/16
 */

/**
 * Colors are looked up by cell, a cube of nearby ones, and each cell lists the few palette colors
 * worth comparing. The result is the same as comparing them all.
 */
const CELL_SHIFT = 4;
const CELLS_PER_AXIS = 256 >> CELL_SHIFT;

/**
 * Apply Floyd-Steinberg dithering to RGBA pixel data in-place.
 * After dithering, each pixel's RGB channels are snapped to the nearest palette color.
 *
 * @param rgba - RGBA pixel data (modified in-place)
 * @param width - Image width
 * @param height - Image height
 * @param palette - Array of [r, g, b] palette colors
 */
export function floydSteinbergDither(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  palette: [number, number, number][],
): void {
  const cells: (Int32Array | undefined)[] = Array.from({ length: CELLS_PER_AXIS ** 3 });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;

      const oldR = rgba[i]!;
      const oldG = rgba[i + 1]!;
      const oldB = rgba[i + 2]!;

      const cellR = oldR >> CELL_SHIFT;
      const cellG = oldG >> CELL_SHIFT;
      const cellB = oldB >> CELL_SHIFT;
      const cell = (cellR * CELLS_PER_AXIS + cellG) * CELLS_PER_AXIS + cellB;
      const candidates = (cells[cell] ??= findCandidates([cellR, cellG, cellB], palette));

      const nearest = findNearest(candidates, oldR, oldG, oldB);
      const newR = candidates[nearest]!;
      const newG = candidates[nearest + 1]!;
      const newB = candidates[nearest + 2]!;

      rgba[i] = newR;
      rgba[i + 1] = newG;
      rgba[i + 2] = newB;

      const errR = oldR - newR;
      const errG = oldG - newG;
      const errB = oldB - newB;

      // Distribute error to neighbors
      diffuse(rgba, width, height, x + 1, y, errR, errG, errB, 7 / 16);
      diffuse(rgba, width, height, x - 1, y + 1, errR, errG, errB, 3 / 16);
      diffuse(rgba, width, height, x, y + 1, errR, errG, errB, 5 / 16);
      diffuse(rgba, width, height, x + 1, y + 1, errR, errG, errB, 1 / 16);
    }
  }
}

function diffuse(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x: number,
  y: number,
  errR: number,
  errG: number,
  errB: number,
  factor: number,
): void {
  if (x < 0 || x >= width || y >= height) return;
  const i = (y * width + x) * 4;
  rgba[i] = clamp(rgba[i]! + errR * factor);
  rgba[i + 1] = clamp(rgba[i + 1]! + errG * factor);
  rgba[i + 2] = clamp(rgba[i + 2]! + errB * factor);
}

/** Offset of the first of the closest colors in a flat list of them. */
function findNearest(colors: Int32Array, r: number, g: number, b: number): number {
  let minDist = Infinity;
  let nearest = 0;
  for (let i = 0; i < colors.length; i += 3) {
    const dr = r - colors[i]!;
    const dg = g - colors[i + 1]!;
    const db = b - colors[i + 2]!;
    const dist = dr * dr + dg * dg + db * db;
    if (dist < minDist) {
      minDist = dist;
      nearest = i;
    }
  }
  return nearest;
}

/**
 * The palette colors that can be the closest to some color in a cell, flat and in palette order.
 * One can't be if even its closest point in the cell is farther than another's farthest point.
 */
function findCandidates(
  cell: readonly [number, number, number],
  palette: readonly [number, number, number][],
): Int32Array {
  let bound = Infinity;
  const closest = palette.map((color) => {
    let min = 0;
    let max = 0;
    for (let axis = 0; axis < 3; axis++) {
      const low = (cell[axis]! << CELL_SHIFT) - color[axis]!;
      const high = low + (1 << CELL_SHIFT) - 1;
      const outside = Math.max(low, -high, 0);
      min += outside * outside;
      max += Math.max(low * low, high * high);
    }
    bound = Math.min(bound, max);
    return min;
  });
  return Int32Array.from(palette.filter((_, index) => closest[index]! <= bound).flat());
}

function clamp(value: number): number {
  return value < 0 ? 0 : value > 255 ? 255 : Math.trunc(value + 0.5);
}
