// What the assembly viewport draws, computed without a viewport: the assembly's
// own built-in origin + planes (Stage 6c's deferred render item) and one render
// group per part instance.
//
// Part meshes arrive with their solved transform already baked into the vertices
// (solveAssembly applies it worker-side), so a group needs no transform at rest.
// During a drag the group carries the last solved drag delta from the seed pose,
// which lands the part at the solved pose without re-meshing anything.

import type { AssemblyDoc, PartResult, PartInstance, Transform3D } from '@/types/cad'
import type { PartRenderItem } from '@/utils/partRender'
import { getPartsToRender } from '@/utils/partRender'
import { isPartShown } from '@/utils/assemblyVisibility'
import type { BundleSheet } from '@/kernel/partBundle'
import { flatDisplayMesh, poseFlatDisplay } from '@/utils/flatDisplayMesh'
import { boundsCentre, computeVertexBounds, type VertexBounds } from '@/utils/geometry/vertexBounds'
import { poseOffsetFor, drawnPose, type ManipulationSession } from '@/utils/partManipulation'
import {
  invertTransform,
  rotateVector,
  transformPoint,
  transformQuat,
  transformsEqual,
  transformTranslation,
  type Quat,
  type Vec3,
} from '@/utils/transform3d'
import {
  ASSEMBLY_FRONT_ID,
  ASSEMBLY_ORIGIN_ID,
  ASSEMBLY_RIGHT_ID,
  ASSEMBLY_TOP_ID,
} from '@/utils/assemblyBuiltins'
import { BUILTIN_PLANE_ROTATIONS, DEFAULT_PLANE_SIZE } from '@/utils/builtinPlanes'

// The assembly's plane quads use the part editor's default extent (ReferencePlane.tsx).
export const ASSEMBLY_PLANE_SIZE = DEFAULT_PLANE_SIZE

export interface AssemblyBuiltinItem {
  id: string
  kind: 'origin' | 'plane'
  label: string
  // Euler rotation of the plane quad; unused for the origin.
  rotation: [number, number, number]
}

// Same convention as the part editor's built-ins (Viewport/index.tsx): Front
// faces +Z, Top faces +Y, Right faces +X. The assembly anchors in
// kernel/solveAssembly.ts carry the matching normals.
const BUILTIN_RENDER: Record<string, AssemblyBuiltinItem> = {
  [ASSEMBLY_ORIGIN_ID]: { id: ASSEMBLY_ORIGIN_ID, kind: 'origin', label: 'Origin', rotation: [0, 0, 0] },
  [ASSEMBLY_FRONT_ID]:  { id: ASSEMBLY_FRONT_ID,  kind: 'plane',  label: 'Front',  rotation: BUILTIN_PLANE_ROTATIONS.builtin_plane_front },
  [ASSEMBLY_TOP_ID]:    { id: ASSEMBLY_TOP_ID,    kind: 'plane',  label: 'Top',    rotation: BUILTIN_PLANE_ROTATIONS.builtin_plane_top },
  [ASSEMBLY_RIGHT_ID]:  { id: ASSEMBLY_RIGHT_ID,  kind: 'plane',  label: 'Right',  rotation: BUILTIN_PLANE_ROTATIONS.builtin_plane_right },
}

/** One row in the tree's Origin section: a built-in and whether it is shown. */
export interface AssemblyBuiltinListItem {
  id: string
  kind: 'origin' | 'plane'
  label: string
  visible: boolean
}

/**
 * The assembly's own frame as tree rows, in document order, whatever their
 * visibility. The tree lists them so a hidden plane can be shown again. The
 * origin is the always-drawn datum (the part editor's FEATURE_VISIBILITY_BY_KIND
 * guarantee), so its row reads visible even if an older document stored false;
 * the viewport's answer is getAssemblyBuiltinsToRender.
 */
export function getAssemblyBuiltins(doc: AssemblyDoc | null): AssemblyBuiltinListItem[] {
  const items: AssemblyBuiltinListItem[] = []
  for (const f of doc?.features ?? []) {
    const item = BUILTIN_RENDER[f.id]
    if (item && item.kind === f.kind) {
      items.push({
        id: item.id,
        kind: item.kind,
        label: item.label,
        visible: item.kind === 'origin' ? true : f.visible === true,
      })
    }
  }
  return items
}

/**
 * The assembly's own frame to draw, in document order. The split mirrors the
 * part editor's tree rule: the origin is the world datum every mate pins to, so
 * it is always drawn, even when the document's features have no origin row
 * (ASSEMBLY_BUILTIN_ANCHORS still offers it as a mate target). The three planes
 * are reference geometry and opt in through a feature's `visible` flag.
 * Non-builtin features are ignored.
 */
export function getAssemblyBuiltinsToRender(doc: AssemblyDoc | null): AssemblyBuiltinItem[] {
  if (!doc) return []
  const items: AssemblyBuiltinItem[] = []
  let originEmitted = false
  for (const f of doc.features ?? []) {
    const item = BUILTIN_RENDER[f.id]
    if (!item || item.kind !== f.kind) continue
    if (item.kind === 'origin') {
      // A hand-written doc could carry two origin rows; the datum is one point.
      if (originEmitted) continue
      items.push(item)
      originEmitted = true
    } else if (f.visible === true) {
      items.push(item)
    }
  }
  if (!originEmitted) items.unshift(BUILTIN_RENDER[ASSEMBLY_ORIGIN_ID])
  return items
}

export interface AssemblyPartGroup {
  handle: string
  // Live drag offset over the already-baked solved pose; identity at rest.
  position: Vec3
  quaternion: Quat
  selected: boolean
  // The selected child leaf inside a rigid sub-assembly, when the subject names
  // one. Absent means the whole instance is highlighted.
  selectedLeaf?: string
  // True while this part is the one under the pointer.
  manipulating: boolean
  items: PartRenderItem[]
}

/** The tree's view-only child state: hidden leaf keys and the selected one. */
export interface AssemblyGroupView {
  hiddenLeafPaths?: ReadonlySet<string>
  selectedLeafPath?: string | null
  // Display-only flat swap: these handles draw their flat blank, and `sheets`
  // holds each handle's per-body patterns in bundle body order (absent for a
  // body with no flat). The pick layers and the mate solve keep reading the
  // folded bodies.
  flatInstances?: ReadonlySet<string>
  sheets?: Record<string, (BundleSheet | undefined)[]>
  // The solved pose baked into the folded meshes, used to place a flat display
  // in the same spot. A handle with none falls back to no pose.
  solvedTransforms?: Readonly<Record<string, Transform3D>>
  // Where the subject was picked. A viewport-origin subject arms the triad and
  // its row, but only a tree-origin one tints the whole body (`selected`) or
  // child leaf; omitted means tree.
  subjectFrom?: 'tree' | 'viewport'
}

/**
 * `manipulation` offsets only the part being dragged; everything else keeps its
 * solved pose. The offset is measured against the session seed rather than the
 * baked transform, so the part is drawn where the solver returned it even when
 * a mate had pulled it off its seed.
 *
 * `settlingOffsets` are the same offsets for drags already committed but not yet
 * re-meshed by a solve. Dropping a part's offset the instant the pointer came up
 * snapped it back to its pre-drag mesh for the length of the solve, so the
 * offset outlives the session and only the re-bake retires it.
 *
 * The ID pick buffer builds its group offset from the same `poseOffsetFor`
 * (assemblyPick.ts's offsetPickBodies), so the drawn mesh and the pickable
 * geometry cannot describe different layouts.
 */
export function getAssemblyPartGroups(
  parts: Record<string, PartResult> | undefined,
  instances: PartInstance[],
  manipulation: ManipulationSession | null,
  selectedParts: ReadonlySet<string>,
  settlingOffsets: Record<string, Transform3D> = {},
  view: AssemblyGroupView = {},
): AssemblyPartGroup[] {
  const byHandle = new Map<string, PartRenderItem[]>()
  for (const item of getPartsToRender(parts, undefined, undefined, undefined)) {
    const list = byHandle.get(item.featureId)
    if (list) list.push(item)
    else byHandle.set(item.featureId, [item])
  }

  const groups: AssemblyPartGroup[] = []
  const hiddenLeaves = view.hiddenLeafPaths
  const tintsWholePart = view.subjectFrom !== 'viewport'
  for (const inst of instances) {
    const all = byHandle.get(inst.handle)
    const items = all?.filter(item => isPartShown(inst, item.leafPath, hiddenLeaves))
    if (!items || items.length === 0) continue

    const manipulating = manipulation?.handle === inst.handle
    // A live drag rides on top of any offset still owed to the last one: both
    // are measured against the same baked mesh. The one helper keeps the render
    // and the ID pick buffer describing the same drawn pose.
    const offset: Transform3D = poseOffsetFor(inst.handle, manipulation, settlingOffsets)
    const sheetPatterns = view.sheets?.[inst.handle]
    // `items` may be filtered by a child leaf eye, so index by the unfiltered
    // body list (`all` is in bundle body order, like `sheetPatterns`).
    const foldedItems = all ?? []
    const drawn = view.flatInstances?.has(inst.handle) === true && sheetPatterns !== undefined
      ? items.map((item) => {
          const sheet = sheetPatterns[foldedItems.indexOf(item)]
          if (sheet === undefined) return item
          const display = flatDisplayMesh(sheet)
          const pose = view.solvedTransforms?.[inst.handle]
          const posed = pose === undefined ? display : poseFlatDisplay(display, pose)
          return { ...item, mesh: posed.mesh, edges: posed.edges }
        })
      : items

    groups.push({
      handle: inst.handle,
      position: transformTranslation(offset),
      quaternion: transformQuat(offset),
      selected: tintsWholePart && selectedParts.has(inst.handle),
      ...(tintsWholePart && view.selectedLeafPath != null && { selectedLeaf: view.selectedLeafPath }),
      manipulating,
      items: drawn,
    })
  }
  return groups
}

/**
 * The drawn pose of every handle the scene draws: the pose its bodies are baked
 * at, carried by a live drag delta or by a settling offset a committed drag
 * still owes. The render groups and the ID pick buffer both build from this, so
 * they cannot describe different layouts.
 */
export function drawnPoseTable(
  transforms: Record<string, Transform3D>,
  manipulation: ManipulationSession | null,
  settling: Record<string, Transform3D>,
): Record<string, Transform3D> {
  const out: Record<string, Transform3D> = {}
  for (const handle of new Set([...Object.keys(transforms), ...Object.keys(settling)])) {
    out[handle] = drawnPose(handle, manipulation, transforms, settling)
  }
  return out
}

/**
 * Section cap render-order bands, one per drawn body across every part group.
 * They must be unique across the whole scene, not just within a group, or two
 * bodies' stencil passes would interleave.
 */
export function capBandsFor(groups: ReadonlyArray<AssemblyPartGroup>): Map<string, number> {
  const bands = new Map<string, number>()
  let next = 0
  for (const group of groups) {
    for (const item of group.items) bands.set(item.key, next++)
  }
  return bands
}

/**
 * Each part's world basis, so an anchor's display rings turn with the part
 * instead of staying world-locked. The viewport poses its anchors at the drawn
 * pose (hover candidates and an open mate editor's committed refs alike), so it
 * passes the drawn pose table here too: a ring and its ball turn together.
 */
export function partBasesFor(
  transforms: Record<string, Transform3D>,
): Record<string, [Vec3, Vec3, Vec3]> {
  const out: Record<string, [Vec3, Vec3, Vec3]> = {}
  for (const handle of Object.keys(transforms)) {
    const q = transformQuat(transforms[handle])
    out[handle] = [
      rotateVector(q, [1, 0, 0]),
      rotateVector(q, [0, 1, 0]),
      rotateVector(q, [0, 0, 1]),
    ]
  }
  return out
}

/**
 * A part's bounding box in the part's own frame. The meshes are world space,
 * baked at `solved` (solveAssembly applies the solved transform worker-side,
 * and a flat display is posed the same way), so every vertex is carried back
 * through the inverse of that pose before the box is taken. The box of the raw
 * vertices would be a world box, which is a different box once the part is
 * rotated; and posing its centre again would apply the pose twice. Hidden
 * bodies are left out, so the box holds what is drawn. Null when there is no
 * vertex to measure (a part still building).
 *
 * Its centre is a display, drag and paste anchor only: never stored in the
 * document, never a mate input.
 */
export function partLocalBox(
  items: ReadonlyArray<Pick<PartRenderItem, 'mesh' | 'visible'>>,
  solved: Transform3D,
): VertexBounds | null {
  const inv = invertTransform(solved)
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  const visit = (x: number, y: number, z: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return
    const local = transformPoint(inv, [x, y, z])
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], local[k])
      max[k] = Math.max(max[k], local[k])
    }
  }
  for (const item of items) {
    if (!item.visible) continue
    const v = item.mesh.vertices
    if (!v) continue
    if (v instanceof Float32Array) {
      for (let i = 0; i < v.length; i += 3) visit(v[i], v[i + 1], v[i + 2])
    } else {
      for (const [x, y, z] of v) visit(x, y, z)
    }
  }
  return Number.isFinite(min[0]) ? { min, max } : null
}

// One entry per group, keyed on its first mesh object. The box only changes
// when a solve re-bakes the meshes, so the entry is reused while the same mesh
// objects and the same bake pose come back. A drag frame changes only the
// group's offset, and the grabbed part is dropped from every live tick's
// payload, so its meshes keep their identity and no frame re-scans vertices. A
// flat display is rebuilt with each group list, so it misses here; its blank is
// a handful of vertices.
interface LocalBoxEntry {
  meshes: ReadonlyArray<object>
  visible: ReadonlyArray<boolean>
  solved: Transform3D
  box: VertexBounds | null
}
const localBoxCache = new WeakMap<object, LocalBoxEntry>()

/** `partLocalBox`, reused across calls while the bake is unchanged. */
export function cachedPartLocalBox(
  items: ReadonlyArray<Pick<PartRenderItem, 'mesh' | 'visible'>>,
  solved: Transform3D,
): VertexBounds | null {
  if (items.length === 0) return null
  const key = items[0].mesh
  const hit = localBoxCache.get(key)
  if (
    hit !== undefined &&
    hit.meshes.length === items.length &&
    items.every((item, i) => item.mesh === hit.meshes[i] && item.visible === hit.visible[i]) &&
    transformsEqual(hit.solved, solved)
  ) {
    return hit.box
  }
  const box = partLocalBox(items, solved)
  localBoxCache.set(key, {
    meshes: items.map(item => item.mesh),
    visible: items.map(item => item.visible),
    solved,
    box,
  })
  return box
}

/** One part as drawn: its pose, and its box in its own frame. The box is null
 *  for a hidden part (no render group) and for one with no mesh yet. Before the
 *  first solve the placed transform is the drawn pose. Null for an unknown
 *  handle. */
function drawnPart(
  handle: string,
  groups: ReadonlyArray<AssemblyPartGroup>,
  drawnPoses: Readonly<Record<string, Transform3D>>,
  transforms: Readonly<Record<string, Transform3D>>,
  instances: ReadonlyArray<PartInstance>,
): { pose: Transform3D; box: VertexBounds | null } | null {
  const placed = instances.find(i => i.handle === handle)?.transform
  const pose = drawnPoses[handle] ?? placed
  if (!pose) return null
  // The meshes are baked at the solved pose, never at the drawn one: the bake
  // knows nothing of a drag or a settling offset.
  const baked = transforms[handle] ?? placed
  const group = groups.find(g => g.handle === handle)
  return { pose, box: group && baked ? cachedPartLocalBox(group.items, baked) : null }
}

/**
 * The middle of the common box around `handles` as drawn at `drawnPoses`, the
 * point a paste puts under the cursor. Each part gives the corners of its own
 * box, which are symmetric about that box's centre, so one part alone answers
 * its triad anchor whatever its rotation. A part with no box counts by its
 * origin. Null when no handle has a pose.
 */
export function drawnPartsCentre(
  handles: Iterable<string>,
  groups: ReadonlyArray<AssemblyPartGroup>,
  drawnPoses: Readonly<Record<string, Transform3D>>,
  transforms: Readonly<Record<string, Transform3D>>,
  instances: ReadonlyArray<PartInstance>,
): Vec3 | null {
  const points: Vec3[] = []
  for (const handle of handles) {
    const part = drawnPart(handle, groups, drawnPoses, transforms, instances)
    if (!part) continue
    const { pose, box } = part
    if (!box) {
      points.push(transformTranslation(pose))
      continue
    }
    for (const x of [box.min[0], box.max[0]]) {
      for (const y of [box.min[1], box.max[1]]) {
        for (const z of [box.min[2], box.max[2]]) points.push(transformPoint(pose, [x, y, z]))
      }
    }
  }
  const common = computeVertexBounds(points)
  return common && boundsCentre(common)
}

/** Where the triad gizmo sits and how it is turned. */
export interface GizmoFrame {
  // The part-frame box centre carried by the drawn pose; the part origin while
  // there is no mesh. Also every gizmo gesture's anchor and the ring pivot.
  anchor: Vec3
  // The part's own axes at the drawn pose.
  orientation: Quat
}

/**
 * The triad's frame for one part. `drawn` is the handle's entry in the
 * viewport's drawn pose table (the pose its meshes ride, drag and settling
 * offsets included), the same table the anchors and the ID buffer read, so the
 * triad cannot sit on a different pose from the body it moves. The box centre
 * is rigid with the part: it rides a translate drag and stays put under a ring
 * spin about it. A handle with no render group is a hidden part, which gets no
 * triad.
 */
export function gizmoFrame(
  handle: string | null,
  groups: ReadonlyArray<AssemblyPartGroup>,
  drawnPoses: Readonly<Record<string, Transform3D>>,
  transforms: Readonly<Record<string, Transform3D>>,
  instances: ReadonlyArray<PartInstance>,
): GizmoFrame | null {
  if (!handle || !groups.some(g => g.handle === handle)) return null
  const part = drawnPart(handle, groups, drawnPoses, transforms, instances)
  if (!part) return null
  const { pose, box } = part
  return {
    anchor: box ? transformPoint(pose, boundsCentre(box)) : transformTranslation(pose),
    orientation: transformQuat(pose),
  }
}
