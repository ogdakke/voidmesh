// An entity showing a video's current frame as it is.
@group(1) @binding(0) var video: texture_external;
const STATE: u32 = 3u;

fn picture(at: vec2f, size: vec2f, _layer: u32) -> vec4f {
  return textureSampleBaseClampToEdge(video, smp, at / size);
}

// @include "world-common.wgsl"
