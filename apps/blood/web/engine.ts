import wasmUrl from "./voidmesh.wasm?url";

/** What `wasm/root.blood` exports. A canvas's handle is a `bigint`; pointers come back signed. */
interface Exports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?: () => void;
  blood_alloc: (bytes: number, align: number) => number;
  blood_free: (pointer: number, bytes: number) => void;
  vm_open: (maxLayers: number) => bigint;
  vm_close: (canvas: bigint) => void;
  vm_resize: (canvas: bigint, width: number, height: number) => void;
  vm_budgets: (canvas: bigint, cold: number, resize: number, pixels: number, bytes: number) => void;
  vm_screen_sized: (canvas: bigint, on: number) => void;
  vm_asset: (canvas: bigint, width: number, height: number, flags: number) => number;
  vm_touch: (canvas: bigint, asset: number) => void;
  vm_forget: (canvas: bigint, id: number) => void;
  vm_look: (canvas: bigint, pointer: number, length: number) => number;
  vm_add: (
    canvas: bigint,
    what: number,
    whatLength: number,
    rects: number,
    rectsLength: number,
  ) => number;
  vm_restyle: (canvas: bigint, id: number, look: number) => void;
  vm_restyle_selected: (canvas: bigint, pointer: number, length: number) => void;
  vm_camera: (canvas: bigint, x: number, y: number, zoom: number) => void;
  vm_pan: (canvas: bigint, x: number, y: number) => void;
  vm_zoom_at: (canvas: bigint, x: number, y: number, zoom: number) => void;
  vm_fit: (canvas: bigint, margin: number) => void;
  vm_camera_get: (canvas: bigint, pointer: number, length: number) => void;
  vm_hit: (canvas: bigint, x: number, y: number) => number;
  vm_select: (canvas: bigint, slot: number, on: number) => void;
  vm_select_first: (canvas: bigint, count: number) => void;
  vm_select_all: (canvas: bigint, on: number) => void;
  vm_selected: (canvas: bigint) => number;
  vm_count: (canvas: bigint) => number;
  vm_marquee: (
    canvas: bigint,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    mode: number,
  ) => void;
  vm_marquee_end: (canvas: bigint, keep: number) => void;
  vm_drag: (canvas: bigint, x: number, y: number) => void;
  vm_drag_end: (canvas: bigint, keep: number) => void;
  vm_remove_selected: (canvas: bigint) => void;
  vm_undo: (canvas: bigint) => number;
  vm_redo: (canvas: bigint) => number;
  vm_frame: (
    canvas: bigint,
    clock: number,
    out: number,
    outLength: number,
    world: number,
    worldLength: number,
  ) => void;
  vm_ops: (canvas: bigint, pointer: number, length: number) => void;
  vm_uniforms: (canvas: bigint, pointer: number, length: number) => void;
  vm_insts: (canvas: bigint, from: number, pointer: number, length: number) => void;
  vm_mats: (canvas: bigint, from: number, pointer: number, length: number) => void;
  vm_uploaded: (canvas: bigint) => void;
}

/** Bytes of an instance and of a material: both are eight words. */
export const RECORD_BYTES = 32;
/** Words of the frame's summary and of the world shader's uniforms. */
const SUMMARY_WORDS = 18;
const WORLD_WORDS = 12;

export interface FrameStats {
  /** Materials (an asset under a look) in view. */
  visible: number;
  /** Instances drawn, before the vertex shader drops those out of view. */
  instances: number;
  materials: number;
  processed: number;
  uploads: number;
  /** Visible, with nothing to show yet. */
  unready: number;
  /** Visible at another size than the zoom wants. */
  waiting: number;
  evicted: number;
  draws: number;
  atlasLayers: number;
  /** Textures outside the atlas and scratch. */
  textureBytes: number;
}

/** A planned frame. Its arrays view the module's memory: they are good until the next call. */
export interface PlannedFrame {
  ops: Uint32Array<ArrayBuffer>;
  uniforms: Uint32Array<ArrayBuffer>;
  world: Float32Array<ArrayBuffer>;
  insts: { from: number; bytes: Uint8Array<ArrayBuffer> };
  mats: { from: number; bytes: Uint8Array<ArrayBuffer> };
  busy: boolean;
  stats: FrameStats;
}

export type MarqueeMode = "replace" | "add" | "subtract";

let modulePromise: Promise<WebAssembly.Module> | null = null;

/** A growing buffer in the module's memory. */
class Region {
  readonly #exports: Exports;
  #bytes = 0;
  pointer = 0;

  constructor(exports: Exports) {
    this.#exports = exports;
  }

  reserve(bytes: number): number {
    if (bytes <= this.#bytes) return this.pointer;
    this.free();
    const size = Math.max(4096, 2 ** Math.ceil(Math.log2(bytes)));
    this.pointer = this.#exports.blood_alloc(size, 16) >>> 0;
    if (this.pointer === 0) throw new Error(`Blood engine is out of memory (${size} bytes)`);
    this.#bytes = size;
    return this.pointer;
  }

  free(): void {
    if (this.#bytes > 0) this.#exports.blood_free(this.pointer, this.#bytes);
    this.#bytes = 0;
  }
}

/** The Blood engine: one canvas's entities, camera, selection, undo and frame planning. */
export class BloodEngine {
  readonly #exports: Exports;
  readonly #canvas: bigint;
  readonly #input: Region;
  readonly #input2: Region;
  readonly #summary: Region;
  readonly #ops: Region;
  readonly #uniforms: Region;
  readonly #insts: Region;
  readonly #mats: Region;

  constructor(exports: Exports, maxLayers: number) {
    this.#exports = exports;
    this.#canvas = exports.vm_open(maxLayers);
    this.#input = new Region(exports);
    this.#input2 = new Region(exports);
    this.#summary = new Region(exports);
    this.#ops = new Region(exports);
    this.#uniforms = new Region(exports);
    this.#insts = new Region(exports);
    this.#mats = new Region(exports);
  }

  static async create(options: { maxLayers: number }): Promise<BloodEngine> {
    modulePromise ??= WebAssembly.compileStreaming(fetch(wasmUrl));
    const instance = await WebAssembly.instantiate(await modulePromise, {});
    const exports = instance.exports as unknown as Exports;
    exports.__wasm_call_ctors?.();
    return new BloodEngine(exports, options.maxLayers);
  }

  get memoryBytes(): number {
    return this.#exports.memory.buffer.byteLength;
  }

  get count(): number {
    return this.#exports.vm_count(this.#canvas);
  }

  get selectedCount(): number {
    return this.#exports.vm_selected(this.#canvas);
  }

  resize(width: number, height: number): void {
    this.#exports.vm_resize(this.#canvas, width, height);
  }

  setBudgets(budgets: { cold: number; resize: number; pixels: number; bytes: number }): void {
    const { cold, resize, pixels, bytes } = budgets;
    this.#exports.vm_budgets(this.#canvas, cold, resize, pixels, bytes);
  }

  setScreenSized(on: boolean): void {
    this.#exports.vm_screen_sized(this.#canvas, on ? 1 : 0);
  }

  addAsset(width: number, height: number, kind: { opaque: boolean; video: boolean }): number {
    const flags = (kind.opaque ? 1 : 0) | (kind.video ? 2 : 0);
    return this.#exports.vm_asset(this.#canvas, width, height, flags) >>> 0;
  }

  /** The asset has a new picture. */
  touchAsset(asset: number): void {
    this.#exports.vm_touch(this.#canvas, asset);
  }

  /** Make what an entity shows again, as if it were new. */
  forget(id: number): void {
    this.#exports.vm_forget(this.#canvas, id);
  }

  /** The number of a look (`look.ts`); equal ones share it. */
  look(numbers: Float32Array): number {
    const pointer = this.#writeFloats(this.#input, numbers);
    return this.#exports.vm_look(this.#canvas, pointer, numbers.length) >>> 0;
  }

  /** Add entities on top: an asset and a look each, and x, y, width and height. */
  add(what: Uint32Array, rects: Float32Array): number {
    const whatPointer = this.#input2.reserve(what.byteLength);
    const rectsPointer = this.#writeFloats(this.#input, rects);
    new Uint32Array(this.#exports.memory.buffer, whatPointer, what.length).set(what);
    return (
      this.#exports.vm_add(this.#canvas, whatPointer, what.length, rectsPointer, rects.length) >>> 0
    );
  }

  restyle(id: number, look: number): void {
    this.#exports.vm_restyle(this.#canvas, id, look);
  }

  restyleSelected(numbers: Float32Array): void {
    const pointer = this.#writeFloats(this.#input, numbers);
    this.#exports.vm_restyle_selected(this.#canvas, pointer, numbers.length);
  }

  /** The world point at the canvas's top left, and device pixels per world unit. */
  setCamera(x: number, y: number, zoom: number): void {
    this.#exports.vm_camera(this.#canvas, x, y, zoom);
  }

  getCamera(): { x: number; y: number; zoom: number } {
    const pointer = this.#input.reserve(12);
    this.#exports.vm_camera_get(this.#canvas, pointer, 3);
    const [x = 0, y = 0, zoom = 1] = new Float32Array(this.#exports.memory.buffer, pointer, 3);
    return { x, y, zoom };
  }

  pan(x: number, y: number): void {
    this.#exports.vm_pan(this.#canvas, x, y);
  }

  zoomAt(x: number, y: number, zoom: number): void {
    this.#exports.vm_zoom_at(this.#canvas, x, y, zoom);
  }

  fit(margin: number): void {
    this.#exports.vm_fit(this.#canvas, margin);
  }

  /** The topmost entity's slot at a world point, or null. */
  hit(x: number, y: number): number | null {
    const slot = this.#exports.vm_hit(this.#canvas, x, y);
    return slot < 0 ? null : slot;
  }

  select(slot: number, on: boolean): void {
    this.#exports.vm_select(this.#canvas, slot, on ? 1 : 0);
  }

  selectFirst(count: number): void {
    this.#exports.vm_select_first(this.#canvas, count);
  }

  selectAll(on: boolean): void {
    this.#exports.vm_select_all(this.#canvas, on ? 1 : 0);
  }

  setMarquee(x0: number, y0: number, x1: number, y1: number, mode: MarqueeMode): void {
    const code = mode === "replace" ? 1 : mode === "add" ? 2 : 3;
    this.#exports.vm_marquee(this.#canvas, x0, y0, x1, y1, code);
  }

  endMarquee(keep: boolean): void {
    this.#exports.vm_marquee_end(this.#canvas, keep ? 1 : 0);
  }

  setDrag(x: number, y: number): void {
    this.#exports.vm_drag(this.#canvas, x, y);
  }

  endDrag(keep: boolean): void {
    this.#exports.vm_drag_end(this.#canvas, keep ? 1 : 0);
  }

  removeSelected(): void {
    this.#exports.vm_remove_selected(this.#canvas);
  }

  undo(): boolean {
    return this.#exports.vm_undo(this.#canvas) !== 0;
  }

  redo(): boolean {
    return this.#exports.vm_redo(this.#canvas) !== 0;
  }

  /** Plan a frame at `clock` seconds. */
  frame(clock: number): PlannedFrame {
    const exports = this.#exports;
    const canvas = this.#canvas;
    const summaryPointer = this.#summary.reserve((SUMMARY_WORDS + WORLD_WORDS) * 4);
    const worldPointer = summaryPointer + SUMMARY_WORDS * 4;
    exports.vm_frame(canvas, clock, summaryPointer, SUMMARY_WORDS, worldPointer, WORLD_WORDS);
    const summary = new Uint32Array(exports.memory.buffer, summaryPointer, SUMMARY_WORDS).slice();
    const word = (index: number): number => summary[index] ?? 0;

    const ops = this.#ops.reserve(word(0) * 4);
    const uniforms = this.#uniforms.reserve(word(1) * 4);
    const instCount = word(3) - word(2);
    const matCount = word(5) - word(4);
    const insts = this.#insts.reserve(instCount * RECORD_BYTES);
    const mats = this.#mats.reserve(matCount * RECORD_BYTES);
    exports.vm_ops(canvas, ops, word(0));
    exports.vm_uniforms(canvas, uniforms, word(1));
    if (instCount > 0) exports.vm_insts(canvas, word(2), insts, instCount);
    if (matCount > 0) exports.vm_mats(canvas, word(4), mats, matCount);
    exports.vm_uploaded(canvas);

    // Every buffer is reserved by now, so the memory these view can't move.
    const memory = exports.memory.buffer as ArrayBuffer;
    return {
      ops: new Uint32Array(memory, ops, word(0)),
      uniforms: new Uint32Array(memory, uniforms, word(1)),
      world: new Float32Array(memory, worldPointer, WORLD_WORDS),
      insts: { from: word(2), bytes: new Uint8Array(memory, insts, instCount * RECORD_BYTES) },
      mats: { from: word(4), bytes: new Uint8Array(memory, mats, matCount * RECORD_BYTES) },
      busy: word(6) !== 0,
      stats: {
        visible: word(7),
        materials: word(8),
        processed: word(9),
        uploads: word(10),
        unready: word(11),
        waiting: word(12),
        evicted: word(13),
        draws: word(14),
        atlasLayers: word(15),
        textureBytes: word(16) * 1024,
        instances: word(17),
      },
    };
  }

  destroy(): void {
    this.#exports.vm_close(this.#canvas);
    for (const region of [
      this.#input,
      this.#input2,
      this.#summary,
      this.#ops,
      this.#uniforms,
      this.#insts,
      this.#mats,
    ]) {
      region.free();
    }
  }

  #writeFloats(region: Region, values: Float32Array): number {
    const pointer = region.reserve(values.byteLength);
    new Float32Array(this.#exports.memory.buffer, pointer, values.length).set(values);
    return pointer;
  }
}
