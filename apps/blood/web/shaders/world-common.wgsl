// Every entity on the canvas, instanced (`render/scene.blood`).
//
// Instances hold world rects in z order; each names a material, whose entry says where its
// picture is. Pan, zoom, an open marquee and an ongoing drag are uniforms, so none of them
// touches the instances.

struct World {
  size: vec2f,    // the canvas in pixels
  zoom: f32,      // pixels per world unit
  mode: f32,      // an open marquee's: 0 none, 1 replace, 2 add, 3 subtract
  offset: vec2f,  // the world point at the canvas's top left
  drag: vec2f,    // how far the selection has been dragged, in world units
  marquee: vec4f, // its world box: x0, y0, x1, y1
}

struct Inst {
  rect: vec4f,    // world x, y, width, height
  mat: u32,
  flags: u32,     // bit 0: selected
  pad0: u32,
  pad1: u32,
}

struct Mat {
  tile: vec4f,    // texels of the picture: x, y, width, height
  layer: u32,
  state: u32,     // 0 nothing yet, 1 in the atlas, 2 a texture of its own, 3 a video
  flags: u32,     // bit 0: straight alpha
  pad0: u32,
}

@group(0) @binding(0) var<uniform> w: World;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var<storage, read> insts: array<Inst>;
@group(0) @binding(3) var<storage, read> mats: array<Mat>;

const RING_PX: f32 = 2.0;
const RING: vec4f = vec4f(0.231, 0.510, 0.965, 1.0);

struct V {
  @builtin(position) pos: vec4f,
  @location(0) at: vec2f,                         // 0 to 1 over the picture, past it on the ring
  @location(1) @interpolate(flat) tile: vec4f,
  @location(2) @interpolate(flat) layer: u32,
  @location(3) @interpolate(flat) straight: u32,
}

@vertex
fn vs_world(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> V {
  let inst = insts[ii];
  let m = mats[inst.mat];
  var o: V;
  // Not this draw's, or off the canvas: outside the clip volume.
  o.pos = vec4f(2.0, 2.0, 2.0, 1.0);
  if (m.state != STATE) { return o; }
  var selected = (inst.flags & 1u) != 0u;
  let at = inst.rect.xy + select(vec2f(0.0), w.drag, selected);
  let r = vec4f((at - w.offset) * w.zoom, inst.rect.zw * w.zoom);
  if (w.mode > 0.0) {
    let b = w.marquee;
    let end = inst.rect.xy + inst.rect.zw;
    let hit = inst.rect.x <= b.z && end.x >= b.x && inst.rect.y <= b.w && end.y >= b.y;
    if (w.mode == 1.0) { selected = hit; }
    else if (w.mode == 2.0) { selected = selected || hit; }
    else { selected = selected && !hit; }
  }
  let ring = select(0.0, RING_PX, selected);
  let q = vec4f(r.xy - ring, r.zw + 2.0 * ring);
  if (q.x > w.size.x || q.y > w.size.y || q.x + q.z < 0.0 || q.y + q.w < 0.0) { return o; }
  let c = vec2f(f32(vi & 1u), f32(vi >> 1u));
  let px = q.xy + c * q.zw;
  o.pos = vec4f(px.x / w.size.x * 2.0 - 1.0, 1.0 - px.y / w.size.y * 2.0, 0.0, 1.0);
  o.at = (px - r.xy) / max(r.zw, vec2f(1e-6));
  o.tile = m.tile;
  o.layer = m.layer;
  o.straight = m.flags & 1u;
  return o;
}

@fragment
fn fs_world(in: V) -> @location(0) vec4f {
  // Half a texel inside the picture, so filtering never reads a neighbour's.
  let texel = clamp(in.at * in.tile.zw, vec2f(0.5), in.tile.zw - 0.5);
  let c = picture(in.tile.xy + texel, in.tile.zw, in.layer);
  if (any(in.at < vec2f(0.0)) || any(in.at > vec2f(1.0))) { return RING; }
  return select(c, vec4f(c.rgb * c.a, c.a), in.straight != 0u);
}
