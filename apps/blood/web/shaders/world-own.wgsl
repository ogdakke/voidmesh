// An entity showing a texture of its own.
@group(1) @binding(0) var own: texture_2d<f32>;
const STATE: u32 = 2u;

fn picture(at: vec2f, size: vec2f, _layer: u32) -> vec4f {
  return textureSampleLevel(own, smp, at / size, 0.0);
}

// @include "world-common.wgsl"
