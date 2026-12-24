// Entities showing a tile of the atlas.
@group(1) @binding(0) var atlas: texture_2d_array<f32>;
const STATE: u32 = 1u;

fn picture(at: vec2f, _size: vec2f, layer: u32) -> vec4f {
  return textureSampleLevel(atlas, smp, at / vec2f(textureDimensions(atlas)), layer, 0.0);
}

// @include "world-common.wgsl"
