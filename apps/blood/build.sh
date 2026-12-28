#!/bin/sh
# Builds the engine to web/voidmesh.wasm. Needs Blood 0.0.19, and Clang and wasm-ld 19 or newer
# (`BLOOD_CC`, `BLOOD_WASM_LD`): Blood's wasm32 code uses LLVM IR that 18 can't read.
set -eu
cd "$(dirname "$0")"
"${BLOOD:-blood}" build voidmesh.root --target wasm32-unknown-unknown --emit cdylib -o web/voidmesh.wasm
