// Processing passes reading a texture.
@group(0) @binding(1) var src: texture_2d<f32>;

fn sample_source(uv: vec2f) -> vec4f {
  return textureSampleLevel(src, smp, uv, 0.0);
}

// @include "process-common.wgsl"
