// The assembly drive vocabulary: the operation table spelled for the wire.
//
// Every assembly mutation an agent sends is `{ type: <wire name>, ... }`, mapped
// one-to-one onto ASSEMBLY_OPERATIONS (D9). The mapped type below makes a new
// operation without a catalog row fail `tsc -b`; the runtime validator refuses a
// typo, a missing field, a wrong value and a ref the build cannot resolve, so a
// step is one named outcome instead of a silent no-op.
//
// The wire fields are deliberately flatter than the operation inputs: a script
// authors `position: [x,y,z]` and the validator builds the Transform3D, and a
// mate's refs are drive refs (part-local picks) that the resolver turns into the
// stored {part, anchor, anchor_descriptor} triple (D4).

import type { AssemblyDoc, MateKind, MateRef, MateRefField } from '@/types/cad'
import type { AssemblyOperationId, AssemblyOperationInputs } from '@/utils/assemblyOperations'
import { ASSEMBLY_HANDLE } from '@/utils/assemblyBuiltins'
import { findInstance, findMate } from '@/utils/assemblyMutations'
import { MATE_KINDS, mateParams, normalizeMateLimitDeg } from '@/utils/mateKinds'
import { quatFromEulerXyz } from '@/utils/transform3d'
import type { MateParamPatch } from '@/utils/assemblyMutations'
import type { DriveMateRef, DriveRefFailure, ResolvedDriveRef } from '@/drive/assemblyRefs'
import generatedSchema from './generated/assemblyMutationSchema.json' with { type: 'json' }

export type Vec3Tuple = [number, number, number]

/** A mate offset as a script writes it: a scalar or a partial vector. */
export type DriveMateOffset = number | { x?: number; y?: number; z?: number }

/**
 * The wire mutation union. The typecheck file compares each member's field
 * names, optionality and nullability with its catalog row, so the two cannot
 * drift.
 */
export type AssemblyWireMutation =
  | { type: 'add_part'; handle: string; part: string; partId?: string; position?: Vec3Tuple; rotation?: Vec3Tuple; fixed?: boolean }
  | {
    type: 'add_part_pattern'
    handlePrefix: string
    part: string
    partId?: string
    kind: MateKind
    ref_a: DriveMateRef
    ref_b: DrivePatternRefB
    flip?: boolean
    offset?: DriveMateOffset
    angle?: number
    limit_min?: number
    limit_max?: number
    radius?: number
    ratio?: number
    capture?: boolean
  }
  | {
    type: 'add_step_part'
    handle: string
    file: string
    name?: string
    split?: boolean
    position?: Vec3Tuple
    rotation?: Vec3Tuple
    fixed?: boolean
  }
  | { type: 'duplicate_part'; handle: string; newHandle: string }
  | { type: 'delete_part'; handle: string }
  | { type: 'set_part_position'; handle: string; position: Vec3Tuple }
  | { type: 'set_part_rotation'; handle: string; rotation: Vec3Tuple }
  | { type: 'set_part_doc'; handle: string; part: string; partId?: string }
  | { type: 'set_part_fixed'; handle: string; fixed: boolean; bake?: boolean }
  | { type: 'set_part_visible'; handle: string; visible: boolean }
  | { type: 'set_builtin_visible'; id: string; visible: boolean }
  | {
    type: 'add_mate'
    featureId: string
    kind: MateKind
    label?: string
    ref_a: DriveMateRef
    ref_b: DriveMateRef
    flip?: boolean
    offset?: DriveMateOffset
    angle?: number
    limit_min?: number
    limit_max?: number
    radius?: number
    ratio?: number
    capture?: boolean
  }
  | { type: 'set_mate_ref'; featureId: string; field: MateRefField; ref: DriveMateRef; capture?: boolean }
  | { type: 'clear_mate_ref'; featureId: string; field: string }
  | {
    type: 'update_mate'
    featureId: string
    flip?: boolean | null
    offset?: DriveMateOffset | null
    angle?: number | null
    limit_min?: number | null
    limit_max?: number | null
    radius?: number | null
    ratio?: number | null
  }
  | { type: 'rename_mate'; featureId: string; label: string }
  | { type: 'delete_mate'; featureId: string }
  | { type: 'reorder_part'; handle: string; before: string | null }
  | { type: 'reorder_mate'; featureId: string; before: string | null }

export type AssemblyWireType = AssemblyWireMutation['type']

/** The wire types the drive session expands itself instead of mapping onto one
 *  operation. `add_part_pattern` becomes add_part plus add_mate steps;
 *  `add_step_part` binds a synthesized part document and then adds an instance
 *  against it. */
export type AssemblyMacroType = 'add_part_pattern' | 'add_step_part'

/** The new part's side of a pattern mate: its part is filled per copy, so the
 *  ref names only the pick. */
export type DrivePatternRefB = { selector: unknown } | { query: string } | { anchor: string }

/** The one row where the wire spelling and the operation id differ: the drive
 *  exposes the structural one-shot toggle, never the fold twin. */
export const ASSEMBLY_OPERATION_BY_MUTATION: Readonly<Record<Exclude<AssemblyWireType, AssemblyMacroType>, AssemblyOperationId>> = {
  add_part: 'add_part',
  duplicate_part: 'duplicate_part',
  delete_part: 'delete_part',
  set_part_position: 'set_part_position',
  set_part_rotation: 'set_part_rotation',
  set_part_doc: 'set_part_doc',
  set_part_fixed: 'set_part_fixed_oneshot',
  set_part_visible: 'set_part_visible',
  set_builtin_visible: 'set_builtin_visible',
  add_mate: 'add_mate',
  set_mate_ref: 'set_mate_ref',
  clear_mate_ref: 'clear_mate_ref',
  update_mate: 'update_mate',
  rename_mate: 'rename_mate',
  delete_mate: 'delete_mate',
  reorder_part: 'reorder_part',
  reorder_mate: 'reorder_mate',
}

export type AssemblyFieldType = 'string' | 'number' | 'boolean' | 'vec3' | 'object' | 'ref' | 'offset'

export interface AssemblyFieldInfo {
  type: AssemblyFieldType
  required: boolean
  nullable?: boolean
  note?: string
}

export interface AssemblyMutationInfo {
  summary: string
  fields: Record<string, AssemblyFieldInfo>
  note?: string
}

export type AssemblyMutationFamily = 'parts' | 'mates'

const str = (note?: string) => ({ type: 'string', required: true, ...(note !== undefined && { note }) } as const)
const optStr = (note?: string) => ({ type: 'string', required: false, ...(note !== undefined && { note }) } as const)
const nullableStr = () => ({ type: 'string', required: true, nullable: true } as const)
const optNum = (note?: string) => ({ type: 'number', required: false, ...(note !== undefined && { note }) } as const)
const nullableNum = () => ({ type: 'number', required: false, nullable: true } as const)
const bool = () => ({ type: 'boolean', required: true } as const)
const optBool = (note?: string) => ({ type: 'boolean', required: false, ...(note !== undefined && { note }) } as const)
const nullableBool = () => ({ type: 'boolean', required: false, nullable: true } as const)
const vec3 = (note: string) => ({ type: 'vec3', required: true, note } as const)
const optVec3 = (note: string) => ({ type: 'vec3', required: false, note } as const)
const ref = (note: string) => ({ type: 'ref', required: true, note } as const)
const OFFSET_NOTE = 'A number along A\'s anchor axis, or a partial {x,y,z} in body A\'s part frame (it rotates with A). '
  + 'The sign convention is "B lands at A plus the offset": fixed translates B\'s anchor by it, '
  + 'parallel_plane_distance reads it as the plane separation along A\'s normal, and tangential as a clearance.'
const offsetOptional = () => ({ type: 'offset', required: false, note: OFFSET_NOTE } as const)
const offsetNullable = () => ({ type: 'offset', required: false, nullable: true, note: OFFSET_NOTE } as const)

const POSITION_NOTE = '[x, y, z] in mm, in the assembly frame.'
const ROTATION_NOTE = '[rx, ry, rz] in degrees, extrinsic XYZ (the editor\'s RX/RY/RZ boxes).'

const REF_NOTE =
  'A part-local pick: {part: <instance handle>, query: <a query `select` returned>}, '
  + '{part: <handle>, selector: <a select selector naming exactly one entity>}, '
  + '{part: <handle>, anchor: <anchor id>}, {part: <handle>, anchor: "Origin"} for the part\'s own frame '
  + '(Origin, Top, Front, Right are always available; Origin and Front face +Z, Top +Y, Right +X; a frame '
  + 'anchor\'s point is its part origin, local to that part), '
  + 'or the assembly frame {part: "__assembly", anchor: "AssemblyTop"} '
  + '(AssemblyOrigin, AssemblyTop, AssemblyFront, AssemblyRight). A sub-assembly instance accepts a composite '
  + 'anchor {part: <sub handle>, anchor: <childHandle>/<anchorId>} (or its four frame anchors), or names one '
  + 'leaf with leaf: "<childHandle>[/<grandchild>...]" plus query or selector; the leaf resolves on its own '
  + 'part index and the stored anchor id is prefixed with the leaf path. A query or selector on a sub-assembly '
  + 'without leaf is refused. The selector is an authoring aid and is never stored. '
  + 'axis_from: {query | selector | anchor} on the same part (and leaf) borrows that entity\'s axis for an '
  + 'axis-reading mate (fixed, sliding, rotating, sliding_rotating, parallel, parallel_plane_distance, '
  + 'copy_rotation): a vertex point has no axis, so {part, query: <vertex>, axis_from: {query: <face>}} welds '
  + 'the corner with the face normal. It is stored as axis_anchor and follows that entity through edits; '
  + 'tangential and spherical ignore it. A part pick never infers it on the drive: name it.'

// How `flip` reads, for every row that takes it: the axes as `select` lists
// them, not an idealised face normal, because a circle edge's axis carries the
// orientation its own construction gave it.
const FLIP_NOTE =
  'flip compares the two anchors\' axes as `select` lists them (the `axis` of a circle item, the normal of a '
  + 'flat face, the analytic axis of a cylinder): for faces that is the outward normal, so face-to-face contact '
  + 'between two outward normals needs flip: true, while for circle edges it is the edge\'s own orientation, '
  + 'which depends on how the edge was made. Absent means the default (parallel axes, canonical zero roll).'

// The recipe, stated on the row that takes the flag: update_mate shares
// MATE_PARAM_NOTE but has no capture field of its own, so it must not read as
// if it did.
const CAPTURE_RECIPE_NOTE =
  ' The recommended headless recipe is to place the parts roughly and pass capture: true; the served '
  + 'pin_on_plate example shows it.'

const MATE_PARAM_NOTE =
  'Only the parameters the kind reads are accepted (see mateParams): fixed reads offset, flip, angle; '
  + 'sliding reads flip, angle, limit_min, limit_max; rotating reads offset, flip, angle, limit_min, limit_max; sliding_rotating reads flip; spherical reads none; parallel reads flip; '
  + 'parallel_plane_distance reads offset, flip; tangential reads offset, radius; copy_rotation reads ratio. '
  + 'A rotating offset is the distance along A\'s axis, and its angle is optional: absent leaves the hinge free, a number (even 0) locks the roll. '
  + 'With no angle the hinge\'s zero is the canonical frames\' dihedral, not the seeded pose, so a rotating limit range is absolute roll; '
  + 'a locked angle sits at exactly that value in the same coordinate, so a range around it is that value plus or minus the tolerance. '
  + 'A limit_min/limit_max pair bounds the joint one-sidedly: signed degrees about the same zero as angle on a rotating hinge '
  + '(inside (-180, 180]; an out-of-range endpoint is refused, not folded), millimetres along A\'s axis '
  + '(B\'s anchor from A\'s) on a sliding joint. Inside the range the bound has no row; a missing key is an open end. '
  + 'The reply names a reached bound as `limit: "min" | "max" | "both"` on the mate. '
  + FLIP_NOTE

// What capture does and when it lands, shared by the two rows that take the
// flag. The example it points at is the one the `mutations` tool serves, so a
// client can copy the recipe instead of reconstructing it from prose.
const CAPTURE_NOTE =
  'Place the parts roughly (add_part position/rotation), then pass capture: true: the step measures flip and '
  + 'angle from the instances\' current seeds and freezes the pose you seeded into the mate, instead of making '
  + 'you guess a canonical roll and learn each circle edge\'s axis direction from a failed solve. A fixed mate '
  + 'also stores the seed translation as its offset, carried into A\'s part frame, so "place them, then capture" '
  + 'reproduces the seed exactly. An explicit flip/angle/offset in the same step wins over the captured value, '
  + 'and the step result carries `captured: {flip, angle, roll, offset}` (angle only for fixed and sliding, '
  + 'roll only for rotating, offset only for a fixed mate whose seed translation is non-zero, in A\'s local frame) '
  + 'naming what was measured and which keys the explicit values beat. A rotating mate never captures an angle, '
  + 'because that would lock the hinge: its `roll` is the measured seed roll, reported and never written, in the '
  + 'limit_min/limit_max coordinate (signed degrees in (-180, 180]), so opening N degrees from the seed is '
  + 'angle = roll + N and a bound around the seed is roll plus or minus the tolerance; pass angle explicitly to '
  + 'lock the hinge. Under detail "changed" a step that carries `captured` stays in `steps`. Default false, '
  + 'so a document authored without capture keeps its meaning. A kind with no authored orientation '
  + '(spherical, tangential, copy_rotation) captures nothing.'

const BAKE_NOTE =
  'By default the step bakes the last solve\'s transforms into the instance seeds, exactly as the editor does, '
  + 'so the document keeps the pose on screen. Pass bake: false to keep the authored seed instead: use it right '
  + 'after a solve you do not trust, so a diverged pose is never frozen into the document. The step result '
  + 'reports which pose was kept as `poseKept: "solved" | "seed"`.'

export const ASSEMBLY_MUTATION_CATALOG = {
  add_part: {
    summary: 'Place a bound part or assembly document as an instance with an explicit handle.',
    note: '`part` is a doc_id the run call bound, a part or a sub-assembly; the feature id is derived as `inst_<handle>`. '
      + 'The step result\'s `createdIds` names it. '
      + '`doc_rev` is recorded as 0: the headless binding has no revision. ' + POSITION_NOTE + ' ' + ROTATION_NOTE,
    fields: {
      handle: str('The instance handle, unique in this assembly and never "__assembly".'),
      part: str('The bound part or assembly doc_id, for example rail_400.'),
      partId: optStr('The part (body id) inside a multi-part document to place. A single-part document fills its one part id when omitted; a multi-part document without partId lists its available ids. Refused on an assembly target.'),
      position: optVec3(POSITION_NOTE),
      rotation: optVec3(ROTATION_NOTE),
      fixed: optBool(),
    },
  },
  add_step_part: {
    summary: 'Import a STEP file as a part document and place an instance of it, as one undo step.',
    note: '`file` names an id in the run call\'s `files` map. The session synthesizes the part document that '
      + 'owns the imported body (the built-in references plus one import_step feature), binds it under the derived id `step_<file id>` '
      + 'and places one instance per part it holds: the plain `handle` for one part, `<handle>_1..n` for several, each carrying its part_id; the step result\'s `part` carries {docId, name, fileId, partIds} and `handles`/`partIds` list the placements. Importing the same file '
      + 'again under another handle reuses that one part document (and the name the first import gave it), which '
      + 'is how two copies of one imported body share a bundle. A derived binding that already names a part which does '
      + 'not import this file is refused rather than replaced. '
      + 'With `split: true` the file is parsed once and each solid becomes its own part document, derived id '
      + '`step_<file>#<i>`, placed at identity in solid order: the instances are `<handle>_1..n`, the first is '
      + 'fixed and the rest follow their seed pose. `position`/`rotation` move the whole set; the reply lists the '
      + 'minted handles in `handles` and every binding in `parts`. A one-solid file lands as the plain import, a '
      + 'file with no solids is refused. The split part documents import derived file ids whose bytes exist only '
      + 'inside this call, so a later measure or export call finds no bytes for them. '
      + 'The undo entry covers the instance(s), not the binding: the part documents live outside the assembly. '
      + '`name` labels the import feature and the reply and defaults to the file id. ' + POSITION_NOTE + ' ' + ROTATION_NOTE,
    fields: {
      handle: str('The instance handle, unique in this assembly and never "__assembly". With split it is the prefix of `<handle>_1..n`.'),
      file: str('A file id from the run call\'s `files` map; the synthesized part is bound under `step_<file id>`.'),
      name: optStr('The imported part\'s display name and import label; defaults to the file id.'),
      split: optBool('Import one part per solid instead of one part for the whole file.'),
      position: optVec3(POSITION_NOTE),
      rotation: optVec3(ROTATION_NOTE),
      fixed: optBool(),
    },
  },
  add_part_pattern: {
    summary: 'Add one instance of a part per match of a hole selector, each with its mate, as one undo step.',
    note: 'A macro: it expands into plain add_part and add_mate steps, so the document stores only ordinary '
      + 'instances and mates, never the pattern. `ref_a.selector` names the pattern side and must match one or '
      + 'more entities (a ring of holes, a row); each match, visited by angle about the ring or along the row, '
      + 'becomes the instance `<handlePrefix><i>` (i from 0) seeded so its `ref_b` anchor lands on the match, '
      + 'plus the mate `<handlePrefix><i>_mate`. `ref_b` is the pick on the new part (a selector naming exactly '
      + 'one entity, a query or an anchor id) and carries no `part`. Pass flip: true for face-to-face contact; '
      + 'the seeds put the roll at the canonical zero, so a fixed mate holds that roll and a rotating one stays '
      + 'free. The pattern does not follow later edits to the pattern part: re-expand after changing the hole '
      + 'count. The step result lists the created instance handles and mate ids in `createdIds`, and with '
      + 'capture its `captured` reports the first copy. A failing copy rolls the whole step back. ' + MATE_PARAM_NOTE,
    fields: {
      handlePrefix: str('Prefix of every instance handle, followed by the copy index: nut -> nut0, nut1, ...'),
      part: str('The bound part doc_id every copy instantiates.'),
      partId: optStr('The part (body id) inside a multi-part document to instantiate. A single-part document fills its one part id when omitted.'),
      kind: str(`One of ${MATE_KINDS.join(', ')}; the mate kind of every copy.`),
      ref_a: ref('The pattern side: {part: <instance handle>, selector: <a select selector matching every hole>}. Only the selector form is accepted.'),
      ref_b: {
        type: 'object',
        required: true,
        note: 'The pick on the new part, without a `part`: {selector: <names exactly one entity>}, {query: ...} or {anchor: ...}.',
      },
      flip: optBool(),
      offset: offsetOptional(),
      angle: optNum('Degrees in [0, 360); the absolute roll between the anchors\' canonical frames.'),
      limit_min: optNum('One-sided joint bound: signed degrees in (-180, 180] on a rotating hinge, millimetres on a sliding joint.'),
      limit_max: optNum('The other end of the joint range; absent means open.'),
      radius: optNum('Tangential clearance radius.'),
      ratio: optNum('Copy-rotation ratio.'),
      capture: optBool(CAPTURE_NOTE),
    },
  },
  duplicate_part: {
    summary: 'Copy an instance onto an explicit new handle.',
    fields: {
      handle: str('The instance to copy.'),
      newHandle: str('The copy\'s handle; the feature id is derived as `inst_<newHandle>`.'),
    },
  },
  delete_part: {
    summary: 'Delete a part instance. Mates that referenced it surface as stale.',
    fields: { handle: str() },
  },
  set_part_position: {
    summary: 'Move a part instance to an authored translation.',
    fields: { handle: str(), position: vec3(POSITION_NOTE) },
  },
  set_part_rotation: {
    summary: 'Orient a part instance from an authored Euler triple.',
    fields: { handle: str(), rotation: vec3(ROTATION_NOTE) },
  },
  set_part_doc: {
    summary: 'Point a part instance at another part document (rebind a dangling reference).',
    note: '`part` is a doc_id bound for this call. The instance keeps its handle, pose, fixed flag and '
      + 'visibility; `doc_rev` resets because the old part\'s revision says nothing about the new one. '
      + 'Mates that name the instance keep their ref rows unchanged, since the handle is unchanged. Each '
      + 'anchor is re-resolved against the new part: the stored anchor id, then a deterministic-id re-key '
      + '(anchorByGeomHash), then the stored anchor descriptor can re-find the element, so a part with the '
      + 'same geometry keeps the mate. When the new part carries no matching element the mate reports stale '
      + 'rather than having its refs rewritten. '
      + 'Refusal asymmetry: this row checks `part` against the call\'s binding (`boundPartIds`); a shape-only '
      + 'validation with no binding skips that check, and the operation\'s own throw then surfaces headless '
      + 'as `thrown`. The self/cycle refusal lives only in the operation layer, which checks the binding graph '
      + 'and the host assembly id.',
    fields: {
      handle: str('The instance to rebind.'),
      part: str('The bound part doc_id the instance should point at.'),
      partId: optStr('The part (body id) inside the bound part document. A single-part document fills its one part id when omitted, a multi-part document without partId lists its available ids, and an assembly target clears it.'),
    },
  },
  set_part_fixed: {
    summary: 'Fix or unfix a part instance (the structural one-shot toggle).',
    note: BAKE_NOTE,
    fields: { handle: str(), fixed: bool(), bake: optBool() },
  },
  set_part_visible: {
    summary: 'Show or hide a part instance.',
    fields: { handle: str(), visible: bool() },
  },
  set_builtin_visible: {
    summary: 'Show or hide one of the assembly\'s own reference planes.',
    note: 'The assembly origin is always shown and is never a valid id here; writing it is refused with "The assembly origin is always shown".',
    fields: { id: str('AssemblyTop, AssemblyFront or AssemblyRight.'), visible: bool() },
  },
  add_mate: {
    summary: 'Add a complete mate (both refs, parameters and an optional label) as one step.',
    note: REF_NOTE + ' ' + MATE_PARAM_NOTE + ' The step result\'s `createdIds` names the mate\'s `featureId`. ' + CAPTURE_RECIPE_NOTE,
    fields: {
      featureId: str('The mate feature id; unique in this assembly.'),
      kind: str(`One of ${MATE_KINDS.join(', ')}.`),
      label: optStr(),
      ref_a: ref(REF_NOTE),
      ref_b: ref(REF_NOTE),
      flip: optBool(),
      offset: offsetOptional(),
      angle: optNum('Degrees in [0, 360); the absolute roll between the anchors\' canonical frames.'),
      limit_min: optNum('One-sided joint bound: signed degrees in (-180, 180] on a rotating hinge, millimetres on a sliding joint.'),
      limit_max: optNum('The other end of the joint range; absent means open.'),
      radius: optNum('Tangential clearance radius.'),
      ratio: optNum('Copy-rotation ratio.'),
      capture: optBool(CAPTURE_NOTE),
    },
  },
  set_mate_ref: {
    summary: 'Write one mate reference from a part-local pick.',
    note: REF_NOTE,
    fields: {
      featureId: str(),
      field: str('ref_a or ref_b.'),
      ref: ref(REF_NOTE),
      capture: optBool(CAPTURE_NOTE),
    },
  },
  clear_mate_ref: {
    summary: 'Release one mate reference back to its unpicked state.',
    note: 'The other reference and every parameter are left alone. A half-empty mate is treated '
      + 'as unpicked by the solve, so the parts it used to bind settle freely on the next solve. '
      + 'The step is its own undo entry and arms no pick; re-pick with set_mate_ref.',
    fields: {
      featureId: str(),
      field: str('ref_a or ref_b.'),
    },
  },
  update_mate: {
    summary: 'Patch a mate\'s parameters; a null value deletes the key.',
    note: MATE_PARAM_NOTE + ' A null deletes the key rather than storing it; at least one field must be present.',
    fields: {
      featureId: str(),
      flip: nullableBool(),
      offset: offsetNullable(),
      angle: nullableNum(),
      limit_min: nullableNum(),
      limit_max: nullableNum(),
      radius: nullableNum(),
      ratio: nullableNum(),
    },
  },
  rename_mate: {
    summary: 'Rename a mate. An empty label re-mints the stable default name.',
    fields: { featureId: str(), label: str() },
  },
  delete_mate: {
    summary: 'Delete a mate.',
    fields: { featureId: str() },
  },
  reorder_part: {
    summary: 'Move a part instance before another instance, or last among the parts.',
    fields: { handle: str(), before: nullableStr() },
  },
  reorder_mate: {
    summary: 'Move a mate before another mate, or last among the mates.',
    fields: { featureId: str(), before: nullableStr() },
  },
} as const satisfies { [K in AssemblyWireType]: AssemblyMutationInfo }

export type AssemblyMutationCatalog = typeof ASSEMBLY_MUTATION_CATALOG

export const ASSEMBLY_MUTATION_FAMILY: Record<AssemblyWireType, AssemblyMutationFamily> = {
  add_part: 'parts',
  add_step_part: 'parts',
  add_part_pattern: 'parts',
  duplicate_part: 'parts',
  delete_part: 'parts',
  set_part_position: 'parts',
  set_part_rotation: 'parts',
  set_part_doc: 'parts',
  set_part_fixed: 'parts',
  set_part_visible: 'parts',
  set_builtin_visible: 'parts',
  add_mate: 'mates',
  set_mate_ref: 'mates',
  clear_mate_ref: 'mates',
  update_mate: 'mates',
  rename_mate: 'mates',
  delete_mate: 'mates',
  reorder_part: 'parts',
  reorder_mate: 'mates',
}

export const ASSEMBLY_MUTATION_FAMILIES: readonly AssemblyMutationFamily[] = ['parts', 'mates']

export type AssemblyValidationErrorCode =
  | 'unknown-mutation'
  | 'invalid-mutation'
  | 'unknown-target'
  | 'unresolved-ref'
  | 'invalid-ref'

/** A validated pattern request: shape-checked, not yet expanded (the match
 *  count needs the part builds, which only the drive session has). */
export type PartPatternRequest = Extract<AssemblyWireMutation, { type: 'add_part_pattern' }>

/** A validated STEP import: shape-checked, expanded by the session because the
 *  binding and the part synthesis live there. */
export type StepPartRequest = Extract<AssemblyWireMutation, { type: 'add_step_part' }>

export type AssemblyValidation =
  | { ok: true; operation: AssemblyOperationId; input: AssemblyOperationInputs[AssemblyOperationId] }
  | { ok: true; macro: 'add_part_pattern'; pattern: PartPatternRequest }
  | { ok: true; macro: 'add_step_part'; part: StepPartRequest }
  | { ok: false; error: { code: AssemblyValidationErrorCode; message: string } }

export interface AssemblyValidationContext {
  doc: AssemblyDoc | null
  // The doc_ids the run bound. Null skips the binding rule (a shape-only check).
  boundPartIds: ReadonlySet<string> | null
  // The file ids the run's `files` map carries, so an add_step_part naming a
  // file nobody supplied can be refused before the step runs. Null or absent
  // skips the check (a shape-only validation).
  fileIds?: ReadonlySet<string> | null
  // Resolves a drive ref against the part build. Absent means only the anchor
  // form can resolve; a query or selector is refused with the reason.
  resolveRef?: (ref: DriveMateRef) => ResolvedDriveRef
}

function fail(code: AssemblyValidationErrorCode, message: string): AssemblyValidation {
  return { ok: false, error: { code, message } }
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function json(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function editDistance(a: string, b: string): number {
  const previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let diagonal = previous[0]
    previous[0] = i
    for (let j = 1; j <= b.length; j++) {
      const above = previous[j]
      previous[j] = Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1))
      diagonal = above
    }
  }
  return previous[b.length]
}

export function nearestAssemblyMutationType(type: string): string | null {
  let best: string | null = null
  let bestDistance = 3
  for (const candidate of Object.keys(ASSEMBLY_MUTATION_CATALOG)) {
    const distance = editDistance(type, candidate)
    if (distance < bestDistance) {
      best = candidate
      bestDistance = distance
    }
  }
  return best
}

function matchesFieldType(type: AssemblyFieldType, value: unknown): boolean {
  switch (type) {
    case 'string': return typeof value === 'string'
    case 'number': return isFiniteNumber(value)
    case 'boolean': return typeof value === 'boolean'
    case 'vec3': return Array.isArray(value) && value.length === 3 && value.every(isFiniteNumber)
    case 'object': return isRecord(value)
    case 'offset': return isFiniteNumber(value) || isRecord(value)
    case 'ref': return isRecord(value) && typeof value.part === 'string'
  }
}

function handleList(doc: AssemblyDoc): string[] {
  return (doc.features ?? [])
    .filter(f => f.kind === 'part_instance' && f.instance)
    .map(f => f.instance!.handle)
}

function vec3Problem(value: unknown, label: string, length = 3): string | null {
  if (!Array.isArray(value) || value.length !== length || !value.every(isFiniteNumber)) {
    const shape = length === 3 ? '[x, y, z]' : `${length} finite numbers`
    return `${label} must be ${shape} of finite numbers, got ${json(value)}`
  }
  return null
}

function refShapeProblem(value: unknown, label: string): string | null {
  if (!isRecord(value)) return `${label} must be a ref object, got ${json(value)}`
  if (typeof value.part !== 'string' || value.part === '') return `${label}.part must be a non-empty instance handle`
  const forms = ['query', 'selector', 'anchor'].filter(key => value[key] !== undefined)
  if (forms.length !== 1) {
    return `${label} needs exactly one of query, selector or anchor (got ${forms.length === 0 ? 'none' : forms.join(', ')})`
  }
  const form = forms[0]
  if (form === 'query' && (typeof value.query !== 'string' || value.query === '')) {
    return `${label}.query must be a non-empty query from select`
  }
  if (form === 'selector' && !isRecord(value.selector)) return `${label}.selector must be a selector object`
  if (form === 'anchor' && (typeof value.anchor !== 'string' || value.anchor === '')) {
    return `${label}.anchor must be a non-empty anchor id`
  }
  if (value.leaf !== undefined && (typeof value.leaf !== 'string' || value.leaf === '')) {
    return `${label}.leaf must be a non-empty leaf path`
  }
  for (const key of Object.keys(value)) {
    if (!['part', 'query', 'selector', 'anchor', 'leaf', 'axis_from'].includes(key)) return `${label} has no field ${json(key)}`
  }
  return value.axis_from === undefined ? null : axisFromShapeProblem(value.axis_from, value, label)
}

// The borrowed axis source is a pick of its own on the SAME part (and leaf):
// it may repeat the part, never name another, and never borrow in turn.
function axisFromShapeProblem(value: unknown, owner: { part?: unknown; leaf?: unknown }, label: string): string | null {
  const field = `${label}.axis_from`
  if (owner.part === ASSEMBLY_HANDLE) {
    return `${field}: the assembly frame anchors author their own axes; axis_from applies to a part pick`
  }
  if (!isRecord(value)) return `${field} must be a ref object without part, got ${json(value)}`
  if (value.part !== undefined && value.part !== owner.part) {
    return `${field} must be on the same part as ${label} (${json(owner.part)}); a borrowed axis never crosses parts`
  }
  if (value.leaf !== undefined) return `${field} takes ${label}.leaf; do not repeat a leaf on it`
  if (value.axis_from !== undefined) return `${field} cannot borrow an axis in turn`
  return refShapeProblem(
    { ...value, part: owner.part, ...(owner.leaf !== undefined && { leaf: owner.leaf }) },
    field,
  )
}

function offsetProblem(value: unknown, label: string): string | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? null : `${label} must be a finite number or a {x,y,z} object, got ${json(value)}`
  }
  if (!isRecord(value)) return `${label} must be a finite number or a {x,y,z} object, got ${json(value)}`
  for (const key of Object.keys(value)) {
    if (!['x', 'y', 'z'].includes(key)) return `${label} has no component ${json(key)}; use x, y or z`
    if (!isFiniteNumber(value[key])) return `${label}.${key} must be a finite number, got ${json(value[key])}`
  }
  return null
}

function boundProblem(ctx: AssemblyValidationContext, part: string): string | null {
  if (ctx.boundPartIds === null) return null
  if (ctx.boundPartIds.has(part)) return null
  const bound = [...ctx.boundPartIds].sort()
  return `part "${part}" is not bound; bound parts: ${bound.join(', ') || 'none'}. `
    + 'Bind it with the run call\'s `parts` argument.'
}

function instanceProblem(doc: AssemblyDoc | null, handle: string, label: string): string | null {
  if (handle === ASSEMBLY_HANDLE) {
    return `${label} "${handle}" is the reserved assembly frame, not a part instance; use {part: "__assembly", anchor: ...} in a mate ref`
  }
  if (doc === null) return null
  if (findInstance(doc, handle)) return null
  return `${label} "${handle}" names no part instance; instances: ${handleList(doc).join(', ') || 'none'}`
}

function uniqueHandleProblem(doc: AssemblyDoc | null, handle: string, label: string): string | null {
  if (handle === ASSEMBLY_HANDLE) {
    return `${label} "${handle}" is the reserved assembly frame, not a part instance; pick another handle`
  }
  if (doc === null) return null
  if (!findInstance(doc, handle)) return null
  return `${label} "${handle}" already names a part instance; pick a new handle`
}

function mateProblem(doc: AssemblyDoc | null, featureId: string): string | null {
  if (doc === null) return null
  if (findMate(doc, featureId)) return null
  const ids = (doc.features ?? []).filter(f => f.kind === 'mate').map(f => f.id)
  return `featureId "${featureId}" names no mate; mates: ${ids.join(', ') || 'none'}`
}

// A feature id is unique across the whole assembly (instances, planes and the
// origin as well as mates), or two features would answer to one id.
function uniqueFeatureIdProblem(doc: AssemblyDoc | null, featureId: string): string | null {
  if (doc === null) return null
  const existing = doc.features ?? []
  if (!existing.some(f => f.id === featureId)) return null
  const ids = existing.map(f => f.id).join(', ')
  return `featureId "${featureId}" already names a feature; pick a new id (existing: ${ids})`
}

function builtinProblem(doc: AssemblyDoc | null, id: string): string | null {
  if (doc === null) return null
  const feature = (doc.features ?? []).find(f => f.id === id)
  if (feature && (feature.kind === 'origin' || feature.kind === 'plane')) return null
  const ids = (doc.features ?? [])
    .filter(f => f.kind === 'origin' || f.kind === 'plane')
    .map(f => f.id)
  return `id "${id}" names no built-in reference feature; built-ins: ${ids.join(', ') || 'none'}`
}

function resolveRef(ctx: AssemblyValidationContext, ref: unknown, label: string): { ok: true; ref: MateRef } | { ok: false; message: string; code?: DriveRefFailure['code'] } {
  const shape = refShapeProblem(ref, label)
  // A malformed ref is its own class: the caller fixes the object rather than
  // re-picking geometry.
  if (shape !== null) return { ok: false, code: 'invalid-ref', message: shape }
  const drive = ref as DriveMateRef
  if (ctx.resolveRef) {
    const resolved = ctx.resolveRef(drive)
    return resolved.ok ? resolved : { ok: false, message: resolved.message, code: resolved.code }
  }
  const fromPick = drive.axis_from
  if ('anchor' in drive && (fromPick === undefined || 'anchor' in fromPick)) {
    return {
      ok: true,
      ref: { part: drive.part, anchor: drive.anchor, ...(fromPick && { axis_anchor: fromPick.anchor }) },
    }
  }
  if ('anchor' in drive) {
    return {
      ok: false,
      message: `${label}.axis_from uses a ${'query' in fromPick! ? 'query' : 'selector'}, which needs the part build; `
        + 'the drive resolves it before the step runs',
    }
  }
  return {
    ok: false,
    message: `${label} uses a ${'query' in drive ? 'query' : 'selector'}, which needs the part build; `
      + 'the drive resolves it before the step runs',
  }
}

/** The resolver's own classification, so a caller can tell a misspelled part
 *  handle (unknown-target) from a query the build no longer carries
 *  (unresolved-ref) from a malformed selector (invalid-ref). */
function failRef(failed: { message: string; code?: DriveRefFailure['code'] }): AssemblyValidation {
  return fail(failed.code ?? 'unresolved-ref', failed.message)
}

function mateKindParamProblem(kind: string, param: string): string | null {
  if (!(MATE_KINDS as readonly string[]).includes(kind)) {
    return `kind ${json(kind)} is not a mate kind; use one of ${MATE_KINDS.join(', ')}`
  }
  if (!mateParams(kind as MateKind).includes(param as never)) {
    const reads = mateParams(kind as MateKind)
    const hint = param === 'offset' && kind === 'sliding'
      ? ' an offset on a sliding joint would be a motor, not a mate.'
      : ''
    return `a ${kind} mate does not read ${param}; it reads ${reads.join(', ') || 'nothing'}.${hint}`
  }
  return null
}

function mateParamProblem(kind: string, param: string, value: unknown): string | null {
  const kindProblem = mateKindParamProblem(kind, param)
  if (kindProblem !== null) return kindProblem
  if (param === 'offset') return offsetProblem(value, 'offset')
  if (param === 'flip') return typeof value === 'boolean' ? null : `flip must be a boolean, got ${json(value)}`
  if (!isFiniteNumber(value)) {
    return `${param} must be a finite number, got ${json(value)}; mate expressions are not supported`
  }
  if ((param === 'limit_min' || param === 'limit_max') && kind === 'rotating' &&
    (value <= -180 || value > 180)) {
    return `${param} must be inside (-180, 180] degrees on a rotating mate, got ${json(value)}; `
      + 'a range crossing the +/-180 cut has no single signed spelling'
  }
  return null
}

/** The pair rule for the two bounds, after each value passed its own check. The
 *  rotating comparison normalizes first, because 270 and -90 name one bound and
 *  a range crossing the +/-180 cut is the case this refuses. */
function mateLimitPairProblem(kind: string, min: unknown, max: unknown): string | null {
  if (!isFiniteNumber(min) || !isFiniteNumber(max)) return null
  const fold = (v: number) => kind === 'rotating' ? normalizeMateLimitDeg(v) : v
  if (fold(min) > fold(max)) {
    const hint = kind === 'rotating' ? ' (a rotating range must fit inside (-180, 180] degrees)' : ''
    return `limit_min ${json(min)} must not exceed limit_max ${json(max)}${hint}`
  }
  return null
}

// The placement fields an add_part payload carries, before the validator has
// proven them. Kept structural so both a validated wire step and the STEP macro
// feed one builder without a loose record.
export interface PartPlacementFields {
  handle: string
  partId?: unknown
  position?: unknown
  rotation?: unknown
  fixed?: unknown
}

// The add_part payload both the plain step and the STEP macro build. `part` is
// the bound doc_id; the handle and feature id are derived the same way, so a
// macro copy cannot disagree with an authored one.
export function addPartInput(raw: PartPlacementFields, part: string): AssemblyOperationInputs['add_part'] {
  const position = (raw.position as Vec3Tuple | undefined) ?? [0, 0, 0]
  const rotation = (raw.rotation as Vec3Tuple | undefined) ?? [0, 0, 0]
  const handle = raw.handle as string
  return {
    docId: part,
    docRev: 0,
    ...(raw.partId !== undefined && { partId: raw.partId as string }),
    handle,
    featureId: `inst_${handle}`,
    transform: transformFrom(position, rotation),
    ...(raw.fixed !== undefined && { fixed: raw.fixed as boolean }),
  }
}

function transformFrom(position: Vec3Tuple, rotation: Vec3Tuple) {
  const [rx, ry, rz] = rotation.map(deg => (deg * Math.PI) / 180) as Vec3Tuple
  const [qx, qy, qz, qw] = quatFromEulerXyz([rx, ry, rz])
  const [tx, ty, tz] = position
  return { tx, ty, tz, qx, qy, qz, qw }
}

function matePatch(raw: Record<string, unknown>): MateParamPatch {
  const patch: MateParamPatch = {}
  for (const key of ['flip', 'offset', 'angle', 'limit_min', 'limit_max', 'radius', 'ratio'] as const) {
    if (!(key in raw)) continue
    const value = raw[key]
    patch[key] = value === null ? undefined : value as never
  }
  return patch
}

function paramFieldsPresent(raw: Record<string, unknown>): string[] {
  return ['flip', 'offset', 'angle', 'limit_min', 'limit_max', 'radius', 'ratio'].filter(key => raw[key] !== undefined)
}

/**
 * Validate one untyped assembly mutation. Field presence, JSON type and the
 * value a field may hold are checked; a mate ref is resolved here so the stored
 * document only ever carries the durable triple (D4).
 */
export function validateAssemblyMutation(
  raw: unknown,
  ctx: AssemblyValidationContext,
): AssemblyValidation {
  if (!isRecord(raw)) return fail('invalid-mutation', 'an assembly mutation must be an object')
  const type = raw.type
  if (typeof type !== 'string' || type.length === 0) {
    return fail('invalid-mutation', 'an assembly mutation needs a non-empty string "type"')
  }
  const catalog = ASSEMBLY_MUTATION_CATALOG as Record<string, AssemblyMutationInfo | undefined>
  const info = Object.hasOwn(catalog, type) ? catalog[type] : undefined
  if (!info) {
    const suggestion = nearestAssemblyMutationType(type)
    return fail('unknown-mutation', `unknown assembly mutation type "${type}"${suggestion ? `; did you mean "${suggestion}"?` : ''}`)
  }
  for (const key of Object.keys(raw)) {
    if (key === 'type') continue
    if (!Object.hasOwn(info.fields, key)) {
      return fail('invalid-mutation', `assembly mutation "${type}" has no field "${key}"`)
    }
  }
  // A value whose shape the value rules can explain better is deferred to them:
  // a rotation of length 2 and an expression angle get a message that names the
  // accepted spelling instead of the generic JSON type.
  const deferred = new Set(['angle', 'radius', 'ratio', 'limit_min', 'limit_max', 'offset', 'flip', 'position', 'rotation'])
  for (const [name, field] of Object.entries(info.fields)) {
    const value = raw[name]
    if (value === undefined) {
      if (field.required) return fail('invalid-mutation', `assembly mutation "${type}" is missing required field "${name}"`)
      continue
    }
    if (value === null) {
      if (field.nullable === true) continue
      return fail('invalid-mutation', `assembly mutation "${type}" field "${name}" must be ${field.type}, got null`)
    }
    if (!matchesFieldType(field.type, value) && !deferred.has(name)) {
      return fail('invalid-mutation', `assembly mutation "${type}" field "${name}" must be ${field.type}, got ${json(value)}`)
    }
  }
  return validateValues(type as AssemblyWireType, raw, ctx)
}

function validateValues(
  type: AssemblyWireType,
  raw: Record<string, unknown>,
  ctx: AssemblyValidationContext,
): AssemblyValidation {
  const doc = ctx.doc
  switch (type) {
    case 'add_part': {
      const handle = raw.handle as string
      const handleProblem = uniqueHandleProblem(doc, handle, 'handle')
      if (handleProblem !== null) return fail('invalid-mutation', handleProblem)
      const idProblem = uniqueFeatureIdProblem(doc, `inst_${handle}`)
      if (idProblem !== null) return fail('invalid-mutation', idProblem)
      const partProblem = boundProblem(ctx, raw.part as string)
      if (partProblem !== null) return fail('unknown-target', partProblem)
      if (raw.partId === '') return fail('invalid-mutation', 'partId must be a non-empty part id')
      return {
        ok: true,
        operation: 'add_part',
        input: addPartInput({
          handle,
          partId: raw.partId,
          position: raw.position,
          rotation: raw.rotation,
          fixed: raw.fixed,
        }, raw.part as string),
      }
    }
    case 'add_step_part': {
      const handle = raw.handle as string
      const handleProblem = uniqueHandleProblem(doc, handle, 'handle')
      if (handleProblem !== null) return fail('invalid-mutation', handleProblem)
      const idProblem = uniqueFeatureIdProblem(doc, `inst_${handle}`)
      if (idProblem !== null) return fail('invalid-mutation', idProblem)
      const file = raw.file as string
      if (file === '') return fail('invalid-mutation', 'file must be a non-empty file id from the run call\'s files map')
      if (ctx.fileIds && !ctx.fileIds.has(file)) {
        const available = [...ctx.fileIds].sort()
        return fail('unknown-target', `file "${file}" is not in this call's files map; available: ${available.join(', ') || 'none'}. `
          + 'Pass its bytes with the run call\'s `files` argument.')
      }
      if (raw.name !== undefined && (raw.name as string).trim() === '') {
        return fail('invalid-mutation', 'name must be a non-empty string when given')
      }
      if (raw.split !== undefined && typeof raw.split !== 'boolean') {
        return fail('invalid-mutation', 'split must be a boolean when given')
      }
      if (raw.position !== undefined) {
        const problem = vec3Problem(raw.position, 'position')
        if (problem !== null) return fail('invalid-mutation', problem)
      }
      if (raw.rotation !== undefined) {
        const problem = vec3Problem(raw.rotation, 'rotation')
        if (problem !== null) return fail('invalid-mutation', problem)
      }
      return { ok: true, macro: 'add_step_part', part: raw as StepPartRequest }
    }
    case 'add_part_pattern': {
      const prefix = raw.handlePrefix as string
      if (prefix === '' || prefix === ASSEMBLY_HANDLE) {
        return fail('invalid-mutation', `handlePrefix "${prefix}" must be a non-empty prefix and never "${ASSEMBLY_HANDLE}"`)
      }
      const partProblem = boundProblem(ctx, raw.part as string)
      if (partProblem !== null) return fail('unknown-target', partProblem)
      if (raw.partId === '') return fail('invalid-mutation', 'partId must be a non-empty part id')
      const kind = raw.kind as string
      if (!(MATE_KINDS as readonly string[]).includes(kind)) {
        return fail('invalid-mutation', `kind ${json(kind)} is not a mate kind; use one of ${MATE_KINDS.join(', ')}`)
      }
      for (const param of paramFieldsPresent(raw)) {
        const problem = mateParamProblem(kind, param, raw[param])
        if (problem !== null) return fail('invalid-mutation', problem)
      }
      const limitPair = mateLimitPairProblem(kind, raw.limit_min, raw.limit_max)
      if (limitPair !== null) return fail('invalid-mutation', limitPair)
      const refAShape = refShapeProblem(raw.ref_a, 'ref_a')
      if (refAShape !== null) return fail('invalid-mutation', refAShape)
      const refA = raw.ref_a as { part: string }
      // The pattern rebuilds each copy's ref from its hole alone, so a borrowed
      // axis would validate and vanish; hole edges carry their own axis anyway.
      if ('axis_from' in refA) {
        return fail('invalid-mutation', 'ref_a of a pattern takes no axis_from: each hole edge carries its own axis')
      }
      if (!('selector' in refA)) {
        return fail('invalid-mutation', 'ref_a of a pattern must use a selector that matches every hole, not a query or anchor')
      }
      const instance = instanceProblem(doc, refA.part, 'ref_a.part')
      if (instance !== null) return fail('unknown-target', instance)
      const refB = raw.ref_b
      if (!isRecord(refB)) return fail('invalid-mutation', `ref_b must be a pick object, got ${json(refB)}`)
      const forms = ['query', 'selector', 'anchor'].filter(key => refB[key] !== undefined)
      if (forms.length !== 1) {
        return fail('invalid-mutation', `ref_b needs exactly one of query, selector or anchor (got ${forms.length === 0 ? 'none' : forms.join(', ')})`)
      }
      const form = forms[0]
      if (form === 'selector' ? !isRecord(refB.selector) : typeof refB[form] !== 'string' || refB[form] === '') {
        return fail('invalid-mutation', form === 'selector'
          ? 'ref_b.selector must be a selector object'
          : `ref_b.${form} must be a non-empty string`)
      }
      const extra = Object.keys(refB).find(key => !['query', 'selector', 'anchor'].includes(key))
      if (extra !== undefined) {
        return fail('invalid-mutation', extra === 'part'
          ? 'ref_b carries no part: the pattern fills it per copy'
          : `ref_b has no field ${json(extra)}`)
      }
      return { ok: true, macro: 'add_part_pattern', pattern: raw as PartPatternRequest }
    }
    case 'duplicate_part': {
      const source = instanceProblem(doc, raw.handle as string, 'handle')
      if (source !== null) return fail('unknown-target', source)
      const newHandle = raw.newHandle as string
      const unique = uniqueHandleProblem(doc, newHandle, 'newHandle')
      if (unique !== null) return fail('invalid-mutation', unique)
      const idProblem = uniqueFeatureIdProblem(doc, `inst_${newHandle}`)
      if (idProblem !== null) return fail('invalid-mutation', idProblem)
      return {
        ok: true,
        operation: 'duplicate_part',
        input: { handle: raw.handle as string, newHandle, featureId: `inst_${newHandle}` },
      }
    }
    case 'delete_part':
    case 'set_part_visible':
    case 'set_part_fixed':
    case 'set_part_position':
    case 'set_part_rotation':
    case 'set_part_doc':
    case 'reorder_part': {
      const handle = raw.handle as string
      const problem = instanceProblem(doc, handle, 'handle')
      if (problem !== null) return fail('unknown-target', problem)
      if (type === 'reorder_part' && raw.before !== null && raw.before !== undefined) {
        const before = instanceProblem(doc, raw.before as string, 'before')
        if (before !== null) return fail('unknown-target', before)
      }
      const operation = ASSEMBLY_OPERATION_BY_MUTATION[type]
      if (type === 'delete_part') return { ok: true, operation, input: handle }
      if (type === 'set_part_doc') {
        if (raw.part === '') return fail('invalid-mutation', 'part must be a non-empty doc_id')
        if (raw.partId === '') return fail('invalid-mutation', 'partId must be a non-empty part id')
        const partProblem = boundProblem(ctx, raw.part as string)
        if (partProblem !== null) return fail('unknown-target', partProblem)
        return {
          ok: true,
          operation,
          input: {
            handle,
            docId: raw.part as string,
            ...(raw.partId !== undefined && { partId: raw.partId as string }),
          },
        }
      }
      if (type === 'set_part_visible') {
        return { ok: true, operation, input: { handle, visible: raw.visible as boolean } }
      }
      if (type === 'set_part_fixed') {
        return { ok: true, operation, input: { handle, fixed: raw.fixed as boolean } }
      }
      if (type === 'set_part_position') {
        const problem = vec3Problem(raw.position, 'position')
        if (problem !== null) return fail('invalid-mutation', problem)
        const [tx, ty, tz] = raw.position as Vec3Tuple
        return { ok: true, operation, input: { handle, pos: { tx, ty, tz } } }
      }
      if (type === 'set_part_rotation') {
        const problem = vec3Problem(raw.rotation, 'rotation')
        if (problem !== null) return fail('invalid-mutation', problem)
        const [rx, ry, rz] = raw.rotation as Vec3Tuple
        return { ok: true, operation, input: { handle, euler: { rx, ry, rz } } }
      }
      return {
        ok: true,
        operation,
        input: { movingHandle: handle, beforeHandle: (raw.before as string | null | undefined) ?? null },
      }
    }
    case 'set_builtin_visible': {
      const problem = builtinProblem(doc, raw.id as string)
      if (problem !== null) return fail('unknown-target', problem)
      return {
        ok: true,
        operation: 'set_builtin_visible',
        input: { id: raw.id as string, visible: raw.visible as boolean },
      }
    }
    case 'add_mate': {
      const featureId = raw.featureId as string
      const unique = uniqueFeatureIdProblem(doc, featureId)
      if (unique !== null) return fail('invalid-mutation', unique)
      const kind = raw.kind as string
      if (!(MATE_KINDS as readonly string[]).includes(kind)) {
        return fail('invalid-mutation', `kind ${json(kind)} is not a mate kind; use one of ${MATE_KINDS.join(', ')}`)
      }
      for (const param of paramFieldsPresent(raw)) {
        const problem = mateParamProblem(kind, param, raw[param])
        if (problem !== null) return fail('invalid-mutation', problem)
      }
      const limitPair = mateLimitPairProblem(kind, raw.limit_min, raw.limit_max)
      if (limitPair !== null) return fail('invalid-mutation', limitPair)
      const refA = resolveRef(ctx, raw.ref_a, 'ref_a')
      if (!refA.ok) return failRef(refA)
      const refB = resolveRef(ctx, raw.ref_b, 'ref_b')
      if (!refB.ok) return failRef(refB)
      if (refA.ref.part === refB.ref.part) {
        return fail('invalid-mutation', `a mate needs two different parts; both refs name "${refA.ref.part}"`)
      }
      const patch = matePatch(raw)
      return {
        ok: true,
        operation: 'add_mate',
        input: {
          kind: kind as MateKind,
          id: featureId,
          ...(raw.label !== undefined && { label: raw.label as string }),
          ref_a: refA.ref,
          ref_b: refB.ref,
          ...(Object.keys(patch).length > 0 && { patch }),
        },
      }
    }
    case 'set_mate_ref': {
      const featureId = raw.featureId as string
      const mate = doc === null ? undefined : findMate(doc, featureId)
      const mateMissing = mateProblem(doc, featureId)
      if (mateMissing !== null) return fail('unknown-target', mateMissing)
      const field = raw.field as string
      if (field !== 'ref_a' && field !== 'ref_b') {
        return fail('invalid-mutation', `field must be "ref_a" or "ref_b", got ${json(field)}`)
      }
      const resolved = resolveRef(ctx, raw.ref, 'ref')
      if (!resolved.ok) return failRef(resolved)
      if (mate) {
        const other = field === 'ref_a' ? mate.ref_b : mate.ref_a
        if (other.part !== '' && other.part === resolved.ref.part) {
          return fail('invalid-mutation', `a mate needs two different parts; the other ref already names "${other.part}"`)
        }
      }
      return {
        ok: true,
        operation: 'set_mate_ref',
        input: { id: featureId, field: field as MateRefField, ref: resolved.ref },
      }
    }
    case 'clear_mate_ref': {
      const featureId = raw.featureId as string
      const missing = mateProblem(doc, featureId)
      if (missing !== null) return fail('unknown-target', missing)
      const field = raw.field as string
      if (field !== 'ref_a' && field !== 'ref_b') {
        return fail('invalid-mutation', `field must be "ref_a" or "ref_b", got ${json(field)}`)
      }
      return {
        ok: true,
        operation: 'clear_mate_ref',
        input: { id: featureId, field: field as MateRefField },
      }
    }
    case 'update_mate': {
      const featureId = raw.featureId as string
      const missing = mateProblem(doc, featureId)
      if (missing !== null) return fail('unknown-target', missing)
      const mate = doc === null ? undefined : findMate(doc, featureId)
      const kind = mate?.kind
      const present = paramFieldsPresent(raw)
      if (present.length === 0) {
        return fail('invalid-mutation', 'update_mate needs at least one of flip, offset, angle, limit_min, limit_max, radius or ratio')
      }
      if (kind !== undefined) {
        for (const param of present) {
          if (raw[param] === null) continue
          const problem = mateParamProblem(kind, param, raw[param])
          if (problem !== null) return fail('invalid-mutation', problem)
        }
        // The pair rule reads across the patch: setting one bound is checked
        // against the other bound already in the document.
        const nextBound = (key: 'limit_min' | 'limit_max') => {
          if (raw[key] === null) return undefined
          return raw[key] !== undefined ? raw[key] : mate?.[key]
        }
        const limitPair = mateLimitPairProblem(kind, nextBound('limit_min'), nextBound('limit_max'))
        if (limitPair !== null) return fail('invalid-mutation', limitPair)
      }
      return { ok: true, operation: 'update_mate', input: { id: featureId, patch: matePatch(raw) } }
    }
    case 'rename_mate': {
      const missing = mateProblem(doc, raw.featureId as string)
      if (missing !== null) return fail('unknown-target', missing)
      return {
        ok: true,
        operation: 'rename_mate',
        input: { id: raw.featureId as string, label: raw.label as string },
      }
    }
    case 'delete_mate': {
      const missing = mateProblem(doc, raw.featureId as string)
      if (missing !== null) return fail('unknown-target', missing)
      return { ok: true, operation: 'delete_mate', input: raw.featureId as string }
    }
    case 'reorder_mate': {
      const missing = mateProblem(doc, raw.featureId as string)
      if (missing !== null) return fail('unknown-target', missing)
      if (raw.before !== null && raw.before !== undefined) {
        const beforeMissing = mateProblem(doc, raw.before as string)
        if (beforeMissing !== null) return fail('unknown-target', beforeMissing)
      }
      return {
        ok: true,
        operation: 'reorder_mate',
        input: { movingId: raw.featureId as string, beforeId: (raw.before as string | null | undefined) ?? null },
      }
    }
  }
  return fail('unknown-mutation', `unknown assembly mutation type "${type}"`)
}

/**
 * The Rust `AssemblyMutation` doc comments, keyed by wire type. They are the
 * generated schema's branch descriptions; `add_step_part` and
 * `add_part_pattern` are drive macros with no Rust variant and keep their
 * hand-written summaries. The drift test pins every shared wire type to a row.
 */
export const ASSEMBLY_RUST_DESCRIPTIONS: ReadonlyMap<string, string> = new Map(
  (((generatedSchema as { oneOf?: Array<{ properties?: { type?: { const?: string } }; description?: string }> }).oneOf) ?? [])
    .flatMap(branch => {
      const type = branch.properties?.type?.const
      return type !== undefined && branch.description !== undefined
        ? [[type, branch.description] as const]
        : []
    }),
)

/** The wire fields an example or a caller sees, for the payload and tests.
 *  A shared row's summary is the Rust variant's doc comment, so the published
 *  contract cannot drift from the reducer. */
export function assemblyMutationInfoOf(type: AssemblyWireType): AssemblyMutationInfo {
  const info = ASSEMBLY_MUTATION_CATALOG[type] as AssemblyMutationInfo
  const summary = ASSEMBLY_RUST_DESCRIPTIONS.get(type)
  return summary === undefined ? info : { ...info, summary }
}
