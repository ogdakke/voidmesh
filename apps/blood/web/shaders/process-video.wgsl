// Processing passes reading a video's current frame, without copying it first.
@group(0) @binding(1) var src: texture_external;

fn sample_source(uv: vec2f) -> vec4f {
  return textureSampleBaseClampToEdge(src, smp, uv);
}

// @include "process-common.wgsl"
