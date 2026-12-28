// Instanced composition for consecutive entities sampling one regular GPU texture.

struct ViewportUniforms {
  matrix_row0: vec4f,
  matrix_row1: vec4f,
  matrix_row2: vec4f,
  resolution: vec2f,
  zoom: f32,
  _padding: f32,
}

// Four geometry floats plus packed rotation/scale/flags, 24-byte storage-buffer stride.
struct EntityInstance {
  position: vec2f,
  size: vec2f,
  packedState: u32,
  _padding: u32,
}

struct InteractionUniforms {
  dragOffset: vec2f,
  dragScale: f32,
  dragSelectMode: u32,
  dragSelectBounds: vec4f,
}

@group(0) @binding(0) var<uniform> viewport: ViewportUniforms;
@group(0) @binding(1) var<storage, read> entities: array<EntityInstance>;
@group(0) @binding(2) var entityTexture: texture_2d<f32>;
@group(0) @binding(3) var entitySampler: sampler;
@group(0) @binding(4) var<uniform> interaction: InteractionUniforms;
@group(2) @binding(0) var backdrop: texture_2d<f32>;
@group(2) @binding(1) var<storage, read> textureOpaque: array<u32>;

const BORDER_PX: f32 = 2.0;
const TAU: f32 = 6.283185307179586;
const ROTATION_MASK: u32 = 0xffffu;
const ROTATION_TO_RADIANS: f32 = TAU / 65535.0;
const SCALE_MASK: u32 = 0x3ffu;
const SCALE_MIN: f32 = 0.8;
const SCALE_RANGE: f32 = 0.25;
const SCALE_EXACT_ONE: u32 = 1023u;
const SCALE_DIVISOR: f32 = 1022.0;
const FLAG_SELECTED: u32 = 1u << 26u;
const FLAG_DEBUG: u32 = 1u << 27u;
const FLAG_LOCKED: u32 = 1u << 28u;
const FLAG_PREMULTIPLIED: u32 = 1u << 29u;

fn instanceRotation(entity: EntityInstance) -> f32 {
  return f32(entity.packedState & ROTATION_MASK) * ROTATION_TO_RADIANS;
}

fn instanceScale(entity: EntityInstance) -> f32 {
  let packedScale = (entity.packedState >> 16u) & SCALE_MASK;
  let quantized = SCALE_MIN + f32(packedScale) * (SCALE_RANGE / SCALE_DIVISOR);
  return select(quantized, 1.0, packedScale == SCALE_EXACT_ONE);
}

fn hasInstanceFlag(entity: EntityInstance, flag: u32) -> bool {
  return (entity.packedState & flag) != 0u;
}

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(7) @interpolate(flat) crossingSlice: u32,
  @location(3) world: vec2f,
  @location(4) @interpolate(flat) contactRange: vec2u,
  @location(5) @interpolate(flat) cardSize: vec2f,
  @location(6) @interpolate(flat) cardPose: vec2f,
  @location(1) @interpolate(flat) isSelected: u32,
  @location(2) @interpolate(flat) debugMode: u32,
  @location(8) @interpolate(flat) actionCard: u32,
  @location(9) @interpolate(flat) opaqueMargin: vec2f,
  @location(10) @interpolate(flat) premultiplied: u32,
}

fn intersectsDragSelection(entity: EntityInstance, cosR: f32, sinR: f32) -> bool {
  let halfSize = entity.size * 0.5;
  let entityCenter = entity.position + halfSize;
  let absCosR = abs(cosR);
  let absSinR = abs(sinR);
  let halfExtent = vec2f(
    halfSize.x * absCosR + halfSize.y * absSinR,
    halfSize.x * absSinR + halfSize.y * absCosR,
  );
  let entityMin = entityCenter - halfExtent;
  let entityMax = entityCenter + halfExtent;
  let selectionMin = interaction.dragSelectBounds.xy;
  let selectionMax = selectionMin + interaction.dragSelectBounds.zw;
  return !(
    entityMax.x < selectionMin.x || selectionMax.x < entityMin.x ||
    entityMax.y < selectionMin.y || selectionMax.y < entityMin.y
  );
}

fn compositionVertex(vertexIndex: u32, instanceIndex: u32) -> VertexOutput {

  let entity = entities[instanceIndex];
  let localPos = crossingGrid(vertexIndex);
  let uv = localPos;
  let scale = instanceScale(entity);
  let scaledSize = entity.size * scale;
  let scaleOffset = (entity.size - scaledSize) * 0.5;
  let selected = hasInstanceFlag(entity, FLAG_SELECTED);
  let borderExpand = select(
    vec2f(0.0),
    vec2f(
      BORDER_PX / (scaledSize.x * viewport.zoom),
      BORDER_PX / (scaledSize.y * viewport.zoom),
    ),
    selected,
  );
  let expandedLocalPos = localPos * (vec2f(1.0) + 2.0 * borderExpand) - borderExpand;
  let expandedUV = uv * (vec2f(1.0) + 2.0 * borderExpand) - borderExpand;

  var worldPos = expandedLocalPos * scaledSize;
  let center = scaledSize * 0.5;
  let centered = worldPos - center;
  let rotation = instanceRotation(entity);
  let cosR = cos(rotation);
  let sinR = sin(rotation);
  worldPos = vec2f(
    centered.x * cosR - centered.y * sinR,
    centered.x * sinR + centered.y * cosR,
  ) + center + entity.position + scaleOffset;

  let contactWorld = worldPos;
  let m0 = viewport.matrix_row0;
  let m1 = viewport.matrix_row1;
  let m2 = viewport.matrix_row2;
  let clipPos = vec2f(
    m0.x * worldPos.x + m1.x * worldPos.y + m2.x,
    m0.y * worldPos.x + m1.y * worldPos.y + m2.y,
  );

  var output: VertexOutput;
  output.crossingSlice = vertexIndex / 6u;
  output.position = vec4f(clipPos, 0.0, 1.0);
  output.uv = expandedUV;
  output.world = contactWorld;
  output.contactRange = crossingRange(entity._padding);
  output.position.z = crossingDepth(entity._padding, output.contactRange, selected);
  output.actionCard = crossingIsActive(entity._padding);
  output.opaqueMargin = crossingOcclusionMargin(output.contactRange, scaledSize);
  output.cardSize = scaledSize;
  output.cardPose = vec2f(cosR, sinR);
  output.isSelected = select(0u, 1u, selected);
  output.debugMode = select(0u, 1u, hasInstanceFlag(entity, FLAG_DEBUG));
  output.premultiplied = select(0u, 1u, hasInstanceFlag(entity, FLAG_PREMULTIPLIED));
  return output;
}

@vertex
fn vs_main(@builtin(vertex_index) vertexIndex: u32, @builtin(instance_index) instanceIndex: u32) -> VertexOutput {
  return compositionVertex(vertexIndex, instanceIndex);
}

@vertex
fn vs_occlusion(@builtin(vertex_index) vertexIndex: u32, @builtin(instance_index) instanceIndex: u32) -> VertexOutput {
  if (textureOpaque[instanceIndex] == 0u) {
    var output: VertexOutput;
    output.position = vec4f(2.0, 2.0, 0.0, 1.0);
    return output;
  }
  return compositionVertex(vertexIndex, instanceIndex);
}

@fragment
fn fs_occlusion(input: VertexOutput) {
  if (input.position.z == 0.0 || any(input.uv <= input.opaqueMargin) || any(input.uv >= vec2f(1.0) - input.opaqueMargin)) { discard; }
}

@fragment
fn fs_restore(input: VertexOutput) -> @location(0) vec4f {
  let paint = CrossingPaint(input.crossingSlice, input.isSelected, input.debugMode, vec2f(BORDER_PX) / (input.cardSize * viewport.zoom), input.premultiplied != 0u);
  if (input.actionCard != 0u) { return crossingColor(input.uv, input.world, input.contactRange, input.cardSize, input.cardPose, paint); }
  if (!crossingTouchesLifted(input.world, input.contactRange)) { discard; }
  if (textureOpaque[0] != 0u && all(input.uv > input.opaqueMargin) && all(input.uv < vec2f(1.0) - input.opaqueMargin)) {
    return vec4f(textureLoad(backdrop, vec2i(input.position.xy), 0).rgb, 1.0);
  }
  let alpha = crossingMaterial(input.uv, input.world, input.contactRange, input.cardSize, input.cardPose, paint, true).a;
  return vec4f(textureLoad(backdrop, vec2i(input.position.xy), 0).rgb, alpha);
}

@vertex
fn vs_interactive(
  @builtin(vertex_index) vertexIndex: u32,
  @builtin(instance_index) instanceIndex: u32,
) -> VertexOutput {

  let entity = entities[instanceIndex];
  let localPos = crossingGrid(vertexIndex);
  let uv = localPos;
  let rotation = instanceRotation(entity);
  let scale = instanceScale(entity);
  let cosR = cos(rotation);
  let sinR = sin(rotation);
  let baseSelected = hasInstanceFlag(entity, FLAG_SELECTED);
  let locked = hasInstanceFlag(entity, FLAG_LOCKED);
  var selected = baseSelected;
  if (interaction.dragSelectMode != 0u) {
    let inDragSelection = !locked && intersectsDragSelection(entity, cosR, sinR);
    switch interaction.dragSelectMode {
      case 1u: { selected = inDragSelection; }
      case 2u: { selected = baseSelected || inDragSelection; }
      case 3u: { selected = baseSelected && (locked || !inDragSelection); }
      default: {}
    }
  }
  let hasDragTransform = interaction.dragScale > 0.0;
  let selectedScale = select(scale, interaction.dragScale, selected && hasDragTransform);
  let selectedOffset = select(vec2f(0.0), interaction.dragOffset, selected && hasDragTransform);
  let scaledSize = entity.size * selectedScale;
  let scaleOffset = (entity.size - scaledSize) * 0.5;
  let needsBorder = selected;
  let borderExpand = select(
    vec2f(0.0),
    vec2f(
      BORDER_PX / (scaledSize.x * viewport.zoom),
      BORDER_PX / (scaledSize.y * viewport.zoom),
    ),
    needsBorder,
  );
  let expandedLocalPos = localPos * (vec2f(1.0) + 2.0 * borderExpand) - borderExpand;
  let expandedUV = uv * (vec2f(1.0) + 2.0 * borderExpand) - borderExpand;

  var worldPos = expandedLocalPos * scaledSize;
  let center = scaledSize * 0.5;
  let centered = worldPos - center;
  worldPos = vec2f(
    centered.x * cosR - centered.y * sinR,
    centered.x * sinR + centered.y * cosR,
  ) + center + entity.position + selectedOffset + scaleOffset;

  let contactWorld = worldPos;
  let m0 = viewport.matrix_row0;
  let m1 = viewport.matrix_row1;
  let m2 = viewport.matrix_row2;
  let clipPos = vec2f(
    m0.x * worldPos.x + m1.x * worldPos.y + m2.x,
    m0.y * worldPos.x + m1.y * worldPos.y + m2.y,
  );

  var output: VertexOutput;
  output.crossingSlice = vertexIndex / 6u;
  output.position = vec4f(clipPos, 0.0, 1.0);
  output.uv = expandedUV;
  output.world = contactWorld;
  output.contactRange = crossingRange(entity._padding);
  output.actionCard = crossingIsActive(entity._padding);
  output.opaqueMargin = vec2f(0.0);
  output.cardSize = scaledSize;
  output.cardPose = vec2f(cosR, sinR);
  output.isSelected = select(0u, 1u, selected);
  output.debugMode = select(0u, 1u, hasInstanceFlag(entity, FLAG_DEBUG));
  output.premultiplied = select(0u, 1u, hasInstanceFlag(entity, FLAG_PREMULTIPLIED));
  return output;
}

@fragment
fn fs_main(input: VertexOutput) -> @location(0) vec4f {
  let textureColor = crossingColor(input.uv, input.world, input.contactRange, input.cardSize, input.cardPose, CrossingPaint(input.crossingSlice, input.isSelected, input.debugMode, vec2f(BORDER_PX) / (input.cardSize * viewport.zoom), input.premultiplied != 0u));
  return textureColor;
}

// @include "overlap-crossing.wgsl"
