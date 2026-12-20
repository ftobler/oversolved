// Three runnable assembly examples served by the `mutations` tool: the pin on a
// plate (the smallest real mate), the door frame (the door example's frame,
// abridged) and a nested sub-assembly fixed by its composite frame anchor. Each
// binds named documents and authors its mates in one step, so a client can run
// them end to end after building the parts.
//
// The part scripts are plain part mutations; the assembly steps are the wire
// vocabulary from assemblyMutationCatalog.ts. The catalog test validates every
// example against a resolver, and the real-kernel suite runs the pin on a plate.

import type { ScriptStep } from '@/drive/scriptRunner'
import type { AssemblyWireMutation } from './assemblyMutationCatalog'

export interface AssemblyMutationExample {
  name: string
  summary: string
  // doc_id -> the part script that builds that document.
  parts: Record<string, ScriptStep[]>
  // doc_id -> the assembly script that builds a nested sub-assembly from those
  // parts; the doc_id is bound as one assembly document.
  assemblies?: Record<string, Array<{ mutation: AssemblyWireMutation }>>
  steps: Array<{ mutation: AssemblyWireMutation }>
}

// The letter axis is the sugar mate selectors accept, so the served example
// shows the short spelling an author can use instead of the world vector.
const FLAT_FACE = (axis: 'x' | 'y' | 'z', side: 'min' | 'max') => ({
  kind: 'face' as const,
  where: { and: [{ type: 'flatface' as const }, { extreme: { axis, side } }] },
})

const PLATE_PARTS: Record<string, ScriptStep[]> = {
  plate: [
    { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Plate', plane: '@builtin_plane_front' } },
    { mutation: { type: 'add_rect', featureId: 'sk1', p0: [0, 0], p1: [100, 60] } },
    { mutation: { type: 'add_extrude', featureId: 'ex1', label: 'Plate', sketchQuery: '$sk1', distance: 10, operation: 'new' } },
  ],
  pin: [
    { mutation: { type: 'add_sketch', featureId: 'sk1', label: 'Pin', plane: '@builtin_plane_front' } },
    { mutation: { type: 'add_entity', featureId: 'sk1', kind: 'circle', params: [0, 0, 5] } },
    { mutation: { type: 'add_extrude', featureId: 'ex1', label: 'Pin', sketchQuery: '$sk1', distance: 20, operation: 'new' } },
  ],
}

const PIN_ON_PLATE: AssemblyMutationExample = {
  name: 'pin_on_plate',
  summary: 'A fixed pin floating 5 above a fixed 100 x 60 x 10 plate: seeded roughly, capture: true freezes the '
    + 'contact, flip true for contact, offset 5 puts the pin anchor 5 along the plate face normal (plus convention).',
  parts: PLATE_PARTS,
  steps: [
    { mutation: { type: 'add_part', handle: 'plate', part: 'plate', fixed: true } },
    { mutation: { type: 'add_part', handle: 'pin', part: 'pin', position: [30, 30, 40] } },
    { mutation: {
      type: 'add_mate',
      featureId: 'm1',
      kind: 'fixed',
      ref_a: { part: 'plate', selector: FLAT_FACE('z', 'max') },
      ref_b: { part: 'pin', selector: FLAT_FACE('z', 'min') },
      flip: true,
      // Plus convention: the pin's anchor sits 5 along the plate face's
      // outward normal, floating above the plate rather than sunk into it.
      offset: 5,
      capture: true,
    } },
  ],
}

const SECTION = (docId: string, height: number): ScriptStep[] => [
  { mutation: { type: 'add_sketch', featureId: 'sk1', label: docId, plane: '@builtin_plane_top' } },
  { mutation: { type: 'add_rect', featureId: 'sk1', p0: [-10, -10], p1: [10, 10] } },
  { mutation: { type: 'add_extrude', featureId: 'ex1', label: docId, sketchQuery: '$sk1', distance: height, operation: 'new' } },
]

const DOOR_FRAME: AssemblyMutationExample = {
  name: 'door_frame',
  summary: 'The door example frame: a cube corner block with a long and a short rail fixed to it (two mates).',
  parts: {
    cube: SECTION('cube', 20),
    rail_400: SECTION('rail_400', 400),
    rail_200: SECTION('rail_200', 200),
  },
  steps: [
    { mutation: { type: 'add_part', handle: 'con_bl', part: 'cube', fixed: true } },
    { mutation: { type: 'add_part', handle: 'left', part: 'rail_400', position: [50, 50, 50] } },
    { mutation: { type: 'add_part', handle: 'bottom', part: 'rail_200', position: [50, 50, 50] } },
    { mutation: {
      type: 'add_mate',
      featureId: 'm_left',
      kind: 'fixed',
      ref_a: { part: 'con_bl', selector: FLAT_FACE('y', 'max') },
      ref_b: { part: 'left', selector: FLAT_FACE('y', 'min') },
      flip: true,
    } },
    { mutation: {
      type: 'add_mate',
      featureId: 'm_bottom',
      kind: 'fixed',
      ref_a: { part: 'con_bl', selector: FLAT_FACE('x', 'max') },
      ref_b: { part: 'bottom', selector: FLAT_FACE('y', 'min') },
      flip: true,
    } },
  ],
}

const NESTED_SUBASSEMBLY: AssemblyMutationExample = {
  name: 'nested_subassembly',
  summary: 'A plate-and-pin sub-assembly bound under one doc_id, placed in the parent assembly and fixed to the '
    + 'assembly frame by its composite Origin anchor.',
  parts: PLATE_PARTS,
  assemblies: {
    sub: [
      { mutation: { type: 'add_part', handle: 'plate', part: 'plate', fixed: true } },
      { mutation: { type: 'add_part', handle: 'pin', part: 'pin', position: [30, 30, 10] } },
      { mutation: {
        type: 'add_mate',
        featureId: 'm_sub',
        kind: 'fixed',
        ref_a: { part: 'plate', selector: FLAT_FACE('z', 'max') },
        ref_b: { part: 'pin', selector: FLAT_FACE('z', 'min') },
        flip: true,
      } },
    ],
  },
  steps: [
    { mutation: { type: 'add_part', handle: 'sub', part: 'sub', position: [40, 0, 0] } },
    { mutation: {
      type: 'add_mate',
      featureId: 'm_origin',
      kind: 'fixed',
      ref_a: { part: '__assembly', anchor: 'AssemblyOrigin' },
      ref_b: { part: 'sub', anchor: 'Origin' },
    } },
  ],
}

export const ASSEMBLY_MUTATION_EXAMPLES: readonly AssemblyMutationExample[] = [
  PIN_ON_PLATE,
  DOOR_FRAME,
  NESTED_SUBASSEMBLY,
]
