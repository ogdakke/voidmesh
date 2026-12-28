# Voidmesh in Blood

The canvas engine and renderer core in [Blood](https://github.com/anomalyco/blood), as WebAssembly for the browser. The app doesn't use it; the render bench does.

- `engine/`: camera, entity store with spatial index, undo, selection and shader parameters.
- `render/`: decides what a frame needs (LOD sizes, atlas tiles, budgets, eviction, effect passes) and writes it as a list of commands.
- `wasm/root.blood`: the `vm_*` exports.
- `web/`: the host. `engine.ts` wraps the module, `host.ts` runs its commands on WebGPU, `look.ts` turns the app's shader parameters into the module's.

The module imports nothing: it never calls the host, which reads each frame's commands from its memory.

## Build

`web/voidmesh.wasm` is committed, so only changes to `.blood` files need the toolchain: Blood 0.0.19 and LLVM 19 or later.

```bash
blood test
./build.sh   # BLOOD, BLOOD_CC and BLOOD_WASM_LD override the tools it uses
```

## Bench

`/bench/render.html?renderer=blood` runs the app's scenarios on it. `bun run scripts/blood-bench.ts --scenarios <ids>` compares it with the app's renderer on one machine.

## Not ported

Print and error-diffusion shaders and translucent palette colors, which `look.ts` rejects; and rotation, GIF and SVG sources, progressive blur, the action layer and overlap effects, lens distortion, labels and callouts, disintegration, export, and culling of hidden continuous effects.
