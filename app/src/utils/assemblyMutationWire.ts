// The wire shape of one assembly mutation, mirroring
// `part-core::mutations::assembly::AssemblyMutation`.
//
// The spellings are the TypeScript operation inputs': camelCase for the
// document and feature names, snake_case for the mate fields that mirror the
// document (`ref_a`, `limit_min`). A bake-flagged operation carries the last
// solve's poses and moved set so the Rust reducer can bake and then apply in
// one step, in that order; a mutation with no bake context omits both keys.

import type { MateFeature, MateKind, MateOffset, MateRef, MateRefField, NumberOrExpr, Transform3D } from '@/types/cad'
import type { MateParamPatch } from '@/utils/assemblyMutations'
import type { ViewOptionKey, ViewOptionValue } from '@/utils/viewOptions'

/** The part-instance input `add_part` and `add_parts` share. */
export interface AddPartWire {
  docId: string
  docRev: number
  partId?: string
  handle?: string
  featureId?: string
  transform?: Transform3D
  fixed?: boolean
}

export interface BakeWire {
  // Solved pose by handle. An absent map is an empty one.
  transforms?: Record<string, Transform3D>
  // Handles the last solve moved. Absent means no report: every solved pose is
  // written. An empty list writes none.
  moved?: string[]
}

/** A mate parameter patch with every key explicit. An `undefined` or `null`
 *  value is written as `null`, which the Rust side reads as "delete this key";
 *  the JSON round trip would otherwise drop the key and preserve the value. */
export interface MatePatchWire {
  flip?: boolean | null
  ratio?: number | null
  offset?: MateOffset | null
  radius?: NumberOrExpr | null
  angle?: NumberOrExpr | null
  limit_min?: NumberOrExpr | null
  limit_max?: NumberOrExpr | null
}

export type AssemblyMutationWire =
  | ({ type: 'add_part' } & AddPartWire & BakeWire)
  | ({ type: 'add_parts'; parts: AddPartWire[] } & BakeWire)
  // The clipboard paste: the instances, then the mates between them, one step.
  | ({ type: 'paste_parts'; parts: AddPartWire[]; mates: MateFeature[] } & BakeWire)
  | ({ type: 'duplicate_part'; handle: string; newHandle?: string; featureId?: string } & BakeWire)
  | ({ type: 'delete_part'; handle: string } & BakeWire)
  | { type: 'set_part_visible'; handle: string; visible: boolean }
  | { type: 'set_builtin_visible'; id: string; visible: boolean; label?: string }
  | ({ type: 'set_part_fixed'; handle: string; fixed: boolean } & BakeWire)
  | ({ type: 'set_part_fixed_oneshot'; handle: string; fixed: boolean } & BakeWire)
  | ({ type: 'set_part_position'; handle: string; pos: { tx: number; ty: number; tz: number } } & BakeWire)
  | ({ type: 'set_part_rotation'; handle: string; euler: { rx: number; ry: number; rz: number } } & BakeWire)
  | ({ type: 'align_part'; handle: string; euler: { rx: number; ry: number; rz: number } } & BakeWire)
  | ({ type: 'set_part_doc'; handle: string; docId: string; partId?: string } & BakeWire)
  | ({ type: 'set_part_transform'; handle: string; transform: Transform3D } & BakeWire)
  | {
    type: 'add_mate'
    kind: MateKind
    id: string
    label?: string
    ref_a?: MateRef
    ref_b?: MateRef
    patch?: MatePatchWire
  }
  | {
    type: 'set_mate_ref'
    id: string
    field: MateRefField
    ref: MateRef
    patch?: MatePatchWire
    snap?: { handle: string; transform: Transform3D }
  }
  | { type: 'clear_mate_ref'; id: string; field: MateRefField }
  | { type: 'delete_mate'; id: string }
  | { type: 'update_mate'; id: string; patch: MatePatchWire }
  | { type: 'reorder_part'; movingHandle: string; beforeHandle: string | null }
  | { type: 'reorder_mate'; movingId: string; beforeId: string | null }
  | { type: 'rename_mate'; id: string; label?: string }
  // One viewer option stored in the assembly document's own `view` block.
  | { type: 'set_view_option'; key: ViewOptionKey; value: ViewOptionValue }

/**
 * The engine's spelling of a mate patch. `JSON.stringify` would drop an
 * `undefined` key; the reducer needs the key present to know the editor cleared
 * it, so it becomes `null` (the tri-state's middle value).
 */
export function matePatchWire(patch: MateParamPatch): MatePatchWire {
  const wire: MatePatchWire = {}
  if ('flip' in patch) wire.flip = patch.flip ?? null
  if ('ratio' in patch) wire.ratio = patch.ratio ?? null
  if ('offset' in patch) wire.offset = patch.offset ?? null
  if ('radius' in patch) wire.radius = patch.radius ?? null
  if ('angle' in patch) wire.angle = patch.angle ?? null
  if ('limit_min' in patch) wire.limit_min = patch.limit_min ?? null
  if ('limit_max' in patch) wire.limit_max = patch.limit_max ?? null
  return wire
}
