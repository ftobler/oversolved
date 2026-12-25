/**
 * The one caller of the build's `OversolvedHlr.Project` helper.
 *
 * HLR is the only operation in the kernel that turns a body into drawing
 * segments, and the helper is the only thing that also tells us where each
 * segment came from (a split piece of an original edge, or the face that owns a
 * silhouette). The source indices it returns are positions in the consumer's
 * canonical order (MapShapes explorer order), never identities by themselves;
 * `kernel/drawing/sourceTables.ts` maps them to the body's render indices and
 * then to the minted query strings (architecture R4).
 *
 * Exact is `HLRBRep_Algo`; polygonal is `HLRBRep_PolyAlgo`. The helper returns
 * flat typed arrays so nothing per-segment crosses the wire as an object.
 */

import type { DisposeScope } from './disposeScope'
import type { OccModule, OccShape } from './occTypes'
import type { ViewFrame, Vec3 } from '../drawing/types'

/** What the helper returned, copied into JS-owned arrays. */
export interface HlrRaw {
  algo: HlrOptions['algo']
  // Bits: visible / sharp / smooth / sewn / outline (kernel/drawing/types.ts).
  segClass: Uint8Array
  // Ordinal of the input shape the segment came from (0-based, list order).
  segShape: Int32Array
  // 0 = source is an edge, 1 = source is a face (a silhouette).
  segSourceKind: Uint8Array
  // Canonical edge or face index of the ORIGINAL input shape.
  segSource: Int32Array
  // 0 line, 1 circle arc, 2 ellipse arc, 3 polyline.
  segCurve: Uint8Array
  // `segParamStart[i]..segParamStart[i + 1]` slices `params` for segment i.
  segParamStart: Int32Array
  params: Float64Array
  ms: number
}

export interface HlrOptions {
  algo: 'exact' | 'poly'
  // Include hidden pieces. Off means a visible-only picture.
  hidden: boolean
  // Tangency pieces (Rg1). Fillet blends and smooth joins need them.
  smooth: boolean
  // Sewn/seam pieces (RgN). R7 drops the ones the body marks display-only.
  sewn: boolean
  // Silhouette pieces (outline), which have a face source and no edge.
  outline: boolean
  // Sampling tolerance for curves that are not line/circle/ellipse.
  chordTol?: number
  // Polygonal path only: the mesher angle when a shape is not triangulated.
  angularDeflection?: number
}

/** Exactly the helper's flags argument: bit 0 hidden, 1 smooth, 2 sewn, 3 outline. */
function flagsOf(opts: HlrOptions): number {
  return (opts.hidden ? 1 : 0) | (opts.smooth ? 2 : 0) | (opts.sewn ? 4 : 0) | (opts.outline ? 8 : 0)
}

/** `-dir`: the helper wants the direction toward the viewer. */
function toViewerOf(frame: ViewFrame): Vec3 {
  const d = frame.dir
  return [-d[0], -d[1], -d[2]]
}

/**
 * Project `shapes` in one frame. Every proxy this creates is tracked in the
 * caller's scope, the `withTransientScope` discipline of `features/tangentChain`:
 * a build-lifetime scope keeps them until the build ends, a short-lived one can
 * drop them immediately after the returned arrays are copies. A C++ throw
 * propagates: whether it is a trap (the module is dead) or an ordinary refusal
 * is the caller's decision.
 */
export function projectShapes(
  oc: OccModule,
  scope: DisposeScope,
  shapes: readonly OccShape[],
  frame: ViewFrame,
  opts: HlrOptions,
): HlrRaw {
  const list = scope.track(new oc.TopTools_ListOfShape_1())
  for (const shape of shapes) list.Append_1(shape)
  const origin = scope.track(new oc.gp_Pnt_3(frame.origin[0], frame.origin[1], frame.origin[2]))
  const toViewer = toViewerOf(frame)
  const viewer = scope.track(new oc.gp_Dir_5(toViewer[0], toViewer[1], toViewer[2]))
  const xDir = scope.track(new oc.gp_Dir_5(frame.x_dir[0], frame.x_dir[1], frame.x_dir[2]))
  const raw = oc.OversolvedHlr.Project(
    list,
    origin,
    viewer,
    xDir,
    opts.algo === 'poly' ? 1 : 0,
    flagsOf(opts),
    opts.chordTol ?? 0.1,
    opts.angularDeflection ?? 0.1,
  )
  // The helper hands back typed arrays it owns; copy them so the scope can die
  // before a caller reads a byte.
  return {
    algo: opts.algo,
    segClass: new Uint8Array(raw.segClass),
    segShape: new Int32Array(raw.segShape),
    segSourceKind: new Uint8Array(raw.segSourceKind),
    segSource: new Int32Array(raw.segSource),
    segCurve: new Uint8Array(raw.segCurve),
    segParamStart: new Int32Array(raw.segParamStart),
    params: new Float64Array(raw.params),
    ms: raw.ms,
  }
}

