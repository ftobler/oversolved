// The one document-to-solve adapter: an AssemblyDoc's instances and mates as
// the solve consumes them. The browser hook and the headless assembly session
// both read this module, so the two drivers cannot disagree about which fields
// travel to the solver (a test pins the hook's re-export to it).

import type { AssemblyDoc, AssemblyFeature, MateRef } from '@/types/cad'
import type { MateRefSpec, MateSpec } from '@/kernel/solveAssembly'
import type { PartInputSpec } from '@/kernel/worker/solverProtocol'
import { isMateRefEmpty } from '@/utils/mateKinds'

export function partSpecs(doc: AssemblyDoc): PartInputSpec[] {
  return (doc.features ?? [])
    .filter(f => f.kind === 'part_instance' && f.instance)
    .map(f => ({
      handle: f.instance!.handle,
      doc_id: f.instance!.doc_id,
      transform: f.instance!.transform,
      fixed: f.instance!.fixed,
      visible: f.instance!.visible,
    }))
}

function solveRef(ref: MateRef): MateRefSpec {
  return {
    part: ref.part,
    anchor: ref.anchor,
    anchor_descriptor: ref.anchor_descriptor,
    ...(ref.axis_anchor !== undefined && { axis_anchor: ref.axis_anchor }),
    ...(ref.axis_descriptor !== undefined && { axis_descriptor: ref.axis_descriptor }),
  }
}

export function mateSpecs(doc: AssemblyDoc): MateSpec[] {
  return (doc.features ?? [])
    .filter((f): f is AssemblyFeature => f.kind === 'mate' && !!f.mate)
    // A mate with no picks at all is not a constraint, just an empty editor.
    // The solve's own "a mate needs two different parts" guard would otherwise
    // give a freshly added (or fully released) mate a false error row.
    .filter(f => !(isMateRefEmpty(f.mate!.ref_a) && isMateRefEmpty(f.mate!.ref_b)))
    .map(f => ({
      id: f.id,
      kind: f.mate!.kind,
      // Rebuild each ref from its authored fields only. A hand-edited YAML
      // could carry a stray `inlineAnchor`; dropping it keeps the solve's
      // inline-anchor trust exemption (drag objective only) unreachable from a
      // document. `anchor_descriptor` is the durable identity and must ride
      // along, or a cold-cache resolve loses the only fallback it has. The
      // borrowed axis source rides the same way, with its own descriptor.
      ref_a: solveRef(f.mate!.ref_a),
      ref_b: solveRef(f.mate!.ref_b),
      flip: f.mate!.flip,
      // Passed through in its authored form, scalar or vector: normalizing it
      // needs the anchor axis, which only resolves inside the solve (see
      // `mateOffsetVector` at solveAssembly.ts's record build).
      offset: f.mate!.offset,
      // Authored values, including an expression string: the solve boundary
      // refuses an unresolved one rather than reading it as 0.
      angle: f.mate!.angle,
      // The one-sided joint ranges. They are authored values like the rest and
      // must ride the same adapter, or the solve never sees a bound the editor
      // and the drive both believe they have written.
      limit_min: f.mate!.limit_min,
      limit_max: f.mate!.limit_max,
      radius: f.mate!.radius,
      ratio: f.mate!.ratio,
    }))
}
