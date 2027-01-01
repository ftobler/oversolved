import type { PartDoc, Mutation, SelectorRef, PlaneDef, PlaneDefInput, PickInput } from '@/types/cad'
import { isFaceProjectionSource } from '@/kernel/features/projectionMembers'
import type { FaceBoundaryLookup } from '@/kernel/features/faceBoundary'
import {
  applyMoveVertex,
  applyMoveEntity,
  applyMoveSketchGroup,
  applyResizeCircle,
  applyAddConstraint,
  applyDeleteElements,
  applyAddEntity,
  applyImportDxf,
  applyAddText,
  applyInsertFitPoint,
  applySetFitSplineHandle,
  applyAddEntityWithConstraint,
  applyMoveVertexWithConstraint,
  applyAddProjectedEntity,
  resolveAddProjectedEntity,
  applyAddRect,
  applyAddCenterRect,
  applyAddNgon,
  applyAddThreePointArc,
  applyAddOffset,
  offsetSideFactors,
  applyMirrorEntities,
  applyFilletCorners,
  applySplitEntity,
  applyTrimEntity,
  applyExtendEntity,
  applyPatternEntities,
  applyPasteSketchEntities,
  applySetConstraintValue,
  applySetConstraintPos,
  applySetConstraintSign,
  applySetConstraintDriven,
  applyToggleConstruction,
} from '@/utils/yamlMutations'
import { applyFreezeProjection } from '@/utils/yamlMutations/freezeProjection'
import { MutationRefusal, allFinite, warn } from '@/utils/yamlMutations/helpers'
import { planAddText, sketchEntityCount } from '@/utils/yamlMutations/sketchText'
import { parseDxfProfile } from '@/utils/dxfImport'
import { lengthUnitOf } from '@/utils/lengthUnit'
import { selectionAidFor } from '@/drive/selectionAids'
import { classifyBrepOperand } from '@/tools/operandProjection'
import { applyPortedMutation } from '@/session/partMutationBridge'

type MutationHandlers = {
  [K in Mutation['type']]: (
    doc: PartDoc,
    m: Extract<Mutation, { type: K }>,
    ctx?: MutationContext,
  ) => Mutation | void
}

/** The settled-solve answer a host injects for a projection source that is not
 *  a document row: a body edge/vertex/face query. The headless drive builds it
 *  from the last solved repository; the UI's picks come from that same scene. */
export type ProjectionResolveCheck = (
  source: string,
  featureId: string,
) => { ok: true } | { ok: false; reason: string }

/** What an applier may read besides the document: right now only a face's
 *  current boundary, which the session injects from the last solved bodies so a
 *  face projection's member ids can be derived at add time, and the settled
 *  source check that refuses a projection that would never resolve. */
export interface MutationContext {
  projectionBoundary?: FaceBoundaryLookup
  projectionResolves?: ProjectionResolveCheck
}

// A pick field that also accepts a selector aid. The headless drive resolves a
// selector into the query string before the mutation reaches an applier, and
// the boundary refuses one that did not resolve, so only the stored string form
// lands here. A selector arriving anyway came through an internal caller that
// bypassed both gates (DocSession.execute, or journal replay with
// allowInternal), so it is loud instead of silently dropped.
const UNRESOLVED_PICK =
  'a {selector} pick reached the applier unresolved; the drive resolves it before the step runs'
const resolvedQuery = (value: string | SelectorRef | undefined): string | undefined => {
  if (value === undefined || typeof value === 'string') return value
  throw new Error(UNRESOLVED_PICK)
}
/** A sketch plane query; a blank string is the clear and stores as "". */
const resolvedPlane = (value: string | SelectorRef | undefined): string | undefined => {
  const resolved = resolvedQuery(value)
  return resolved !== undefined && resolved.trim() === '' ? '' : resolved
}
const resolvedQueries = (value: (string | SelectorRef)[] | undefined): string[] | undefined =>
  value?.map((entry) => {
    if (typeof entry === 'string') return entry
    throw new Error(UNRESOLVED_PICK)
  })

// A required single pick. The drive resolves it before the applier, so a
// selector here is the same bypass the optional form refuses.
const resolvedPick = (value: PickInput): string => {
  if (typeof value === 'string') return value
  throw new Error(UNRESOLVED_PICK)
}

// A setter's value is one field of a feature. The covered pick fields take the
// selector spelling too, so resolve them by the same table the drive reads; a
// field the table does not cover (a number, an enum, a skip list) passes
// through untouched.
const resolvedSetterValue = (type: Mutation['type'], field: unknown, value: unknown): unknown => {
  if (typeof field !== 'string' || selectionAidFor(type, field) === undefined) return value
  if (value === null) return null
  if (Array.isArray(value)) return resolvedQueries(value as (string | SelectorRef)[])
  return resolvedQuery(value as string | SelectorRef | undefined)
}

const PLANE_DEFINITION_PICK_FIELDS = ['face', 'edge', 'line', 'point', 'p1', 'p2', 'p3'] as const

// The plane definition's pick fields are resolved one by one; `origin` may also
// be world coordinates, which are not a pick.
function resolvedPlaneDefinition(definition: PlaneDefInput): PlaneDef {
  const next = { ...definition } as PlaneDef
  for (const field of PLANE_DEFINITION_PICK_FIELDS) {
    const value = definition[field]
    if (value !== undefined) next[field] = resolvedPick(value)
  }
  if (definition.origin !== undefined) {
    next.origin = Array.isArray(definition.origin)
      ? definition.origin
      : resolvedPick(definition.origin)
  }
  return next
}

// The drive fills a projection's omitted kind from the element its selector
// matched, so the applier always receives the pair. This fires both for a
// missing kind on a string source (the author must name one) and for a caller
// that skipped both gates with a selector.
const UNRESOLVED_PROJECTION_KIND =
  'add_projected_entity reached the applier without a kind; a string source must name one, '
  + 'and the drive fills it only from a {selector} source it resolved'

/** The feature-definition family: every mutation whose reducer builds a
 *  feature's own payload or edits a field or pick list inside it. The Rust
 *  reducer owns them (`part-core/src/mutations/defs.rs`). */
const DEFS_MUTATION_TYPES = [
  'add_extrude', 'set_extrude_field', 'add_extrude_profile', 'remove_extrude_profile',
  'add_revolve', 'set_revolve_field', 'add_revolve_profile', 'remove_revolve_profile',
  'add_wrap', 'set_wrap_field',
  'add_sweep', 'set_sweep_field', 'add_sweep_profile', 'remove_sweep_profile', 'add_sweep_path', 'remove_sweep_path',
  'add_import_step',
  'add_fillet', 'add_chamfer', 'set_fillet_field', 'set_chamfer_field',
  'add_fillet_edge', 'remove_fillet_edge', 'add_chamfer_edge', 'remove_chamfer_edge',
  'add_shell', 'set_shell_field', 'add_shell_face', 'remove_shell_face',
  'add_move_face', 'set_move_face_field', 'add_move_face_ref', 'remove_move_face_ref',
  'add_delete_face', 'add_delete_face_ref', 'remove_delete_face_ref',
  'add_boolean', 'set_boolean_field', 'add_boolean_tool', 'remove_boolean_tool',
  'add_linear_pattern', 'set_linear_pattern_field', 'add_circular_pattern', 'set_circular_pattern_field',
  'add_curve_pattern', 'set_curve_pattern_field', 'add_curve_pattern_path', 'remove_curve_pattern_path',
  'add_instance_pattern', 'set_instance_pattern_field', 'add_instance_pattern_target', 'remove_instance_pattern_target',
  'add_derive_part', 'set_derive_source',
  'add_pattern', 'add_pattern_source', 'remove_pattern_source',
  'add_delete_body', 'add_delete_body_ref', 'remove_delete_body_ref',
  'add_hole', 'set_hole_field', 'add_hole_location', 'remove_hole_location',
  'add_surface_mark', 'set_surface_mark_field', 'add_surface_mark_face', 'remove_surface_mark_face',
  'add_transform', 'set_transform_field', 'add_transform_body', 'remove_transform_body',
  'add_mirror', 'set_mirror_field', 'add_mirror_source', 'remove_mirror_source',
  'add_split', 'set_split_field', 'add_split_body', 'remove_split_body',
  'add_variable', 'set_variable_field',
  'add_helix', 'set_helix_field',
  'add_sheet_metal_start', 'set_sheet_metal_start_field',
  'add_sheet_edge_flange', 'set_sheet_edge_flange_field', 'add_sheet_edge_flange_edge', 'remove_sheet_edge_flange_edge',
  'add_sheet_bend', 'set_sheet_bend_field',
  'set_sheet_view', 'add_sheet_metal_end', 'set_sheet_metal_end_field',
] as const satisfies readonly Mutation['type'][]

type DefsMutation = Extract<Mutation, { type: (typeof DEFS_MUTATION_TYPES)[number] }>

// A pick that the payload carries as optional: undefined stays undefined, and
// anything else must already be the stored string.
const optionalPick = (value: PickInput | null | undefined): string | null | undefined =>
  value === undefined ? undefined : resolvedPick(value as PickInput)

/**
 * The payload the Rust reducer reads for one feature-definition mutation. The
 * drive resolves every `{selector}` before the session; this is the loud guard
 * for an internal caller that skipped it, and it keeps the old dispatch's
 * spelling rules: a pick list given as null is no list at all.
 */
export function resolvedDefsMutation(m: DefsMutation): DefsMutation {
  switch (m.type) {
    case 'add_extrude':
      return { ...m, up_to: m.up_to === null || m.up_to === undefined ? m.up_to : resolvedPick(m.up_to) }
    case 'add_revolve':
      return { ...m, axis: resolvedQuery(m.axis) as string }
    case 'add_wrap':
      return { ...m, target: optionalPick(m.target) as string | undefined }
    case 'add_fillet':
    case 'add_chamfer':
      return { ...m, edges: resolvedQueries(m.edges) }
    case 'add_shell':
    case 'add_move_face':
    case 'add_delete_face':
    case 'add_surface_mark':
      return { ...m, faces: resolvedQueries(m.faces ?? undefined) }
    case 'add_fillet_edge':
    case 'add_chamfer_edge':
    case 'add_sheet_edge_flange_edge':
      return { ...m, edgeQuery: resolvedPick(m.edgeQuery) }
    case 'add_shell_face':
    case 'add_move_face_ref':
    case 'add_delete_face_ref':
    case 'add_surface_mark_face':
      return { ...m, faceQuery: resolvedPick(m.faceQuery) }
    case 'add_instance_pattern_target':
      return { ...m, targetQuery: resolvedPick(m.targetQuery) }
    case 'add_linear_pattern':
      return {
        ...m,
        direction_query: optionalPick(m.direction_query) as string | undefined,
        direction_2_query: optionalPick(m.direction_2_query) as string | undefined,
      }
    case 'add_circular_pattern':
      return { ...m, axis: optionalPick(m.axis) as string | undefined }
    case 'add_curve_pattern':
      return { ...m, normal_ref: optionalPick(m.normal_ref) as string | undefined }
    case 'add_instance_pattern':
      return { ...m, targets: resolvedQueries(m.targets ?? undefined) }
    case 'add_transform':
      return {
        ...m,
        rotation_axis: optionalPick(m.rotation_axis) as string | undefined,
        translation_from: optionalPick(m.translation_from) as string | undefined,
        translation_to: optionalPick(m.translation_to) as string | undefined,
        direction_query: optionalPick(m.direction_query) as string | undefined,
        scale_center_from: optionalPick(m.scale_center_from) as string | undefined,
      }
    case 'add_mirror':
    case 'add_split':
      return { ...m, plane: optionalPick(m.plane) as string | undefined }
    case 'add_helix':
      return { ...m, reference: optionalPick(m.reference) as string | undefined }
    case 'add_sheet_metal_start':
      return { ...m, fixed_face: optionalPick(m.fixed_face) as string | undefined }
    case 'add_sheet_edge_flange':
      return { ...m, edges: m.edges === undefined ? undefined : resolvedQueries(m.edges ?? undefined) }
    case 'add_sheet_bend':
      return { ...m, line: optionalPick(m.line) as string | undefined }
    // These setters store a pick the drive may have named with a selector.
    case 'set_extrude_field':
    case 'set_revolve_field':
    case 'set_wrap_field':
    case 'set_fillet_field':
    case 'set_chamfer_field':
    case 'set_shell_field':
    case 'set_move_face_field':
    case 'set_linear_pattern_field':
    case 'set_circular_pattern_field':
    case 'set_curve_pattern_field':
    case 'set_instance_pattern_field':
    case 'set_transform_field':
    case 'set_mirror_field':
    case 'set_split_field':
    case 'set_helix_field':
    case 'set_surface_mark_field':
    case 'set_sheet_metal_start_field':
    case 'set_sheet_edge_flange_field':
    case 'set_sheet_bend_field':
    case 'set_sheet_metal_end_field':
      return { ...m, value: resolvedSetterValue(m.type, m.field, m.value) } as DefsMutation
    default:
      return m
  }
}

type DefsType = (typeof DEFS_MUTATION_TYPES)[number]

/** The payload the Rust session applies for one mutation. The session journals
 *  what it sends and Rust never sees the applier's host-side work, so selector
 *  aids, later-resolved projections and a face projection's derived member ids
 *  are resolved here first. A mutation outside this list crosses unchanged. */
export function resolveMutationForSession(
  m: Mutation,
  doc: PartDoc,
  ctx?: MutationContext,
): Mutation | null {
  switch (m.type) {
    case 'set_feature_plane': {
      const plane = resolvedPlane(m.plane)
      if (plane === undefined) throw new Error('set_feature_plane needs a plane')
      return { ...m, plane }
    }
    case 'add_sketch':
      return { ...m, plane: resolvedPlane(m.plane) }
    case 'add_plane':
      return {
        ...m,
        definition: m.definition === undefined ? undefined : resolvedPlaneDefinition(m.definition),
      }
    case 'set_plane_definition_field':
      return {
        ...m,
        value: resolvedSetterValue(m.type, m.field, m.value) as string | number,
      }
    case 'add_projected_entity': {
      const source = resolvedQuery(m.source)
      if (source === undefined) throw new Error(UNRESOLVED_PICK)
      // A face source has no single kind: it derives members instead. Every
      // other source still needs the pick-time kind.
      if (m.kind === undefined && !isFaceProjectionSource(source)) {
        throw new Error(UNRESOLVED_PROJECTION_KIND)
      }
      if (!isFaceProjectionSource(source) && ctx?.projectionResolves !== undefined) {
        const resolved = ctx.projectionResolves(source, m.featureId)
        if (!resolved.ok) throw new MutationRefusal(resolved.reason)
      }
      return resolveAddProjectedEntity(
        doc, m.featureId, m.kind ?? '', source, m.entityId, m.constraintId,
        {
          faceBoundary: ctx?.projectionBoundary,
          members: m.members,
          excluded: m.excluded,
          construction: m.construction,
        },
      )
    }
    case 'add_text': {
      // The glyph expander stays on the host; the reducer writes the rows it is
      // handed. A run that draws nothing is the applier's loud no-op.
      const plan = planAddText(m, sketchEntityCount(doc, m.featureId))
      if ('reason' in plan) {
        warn('applyAddText: refusing text', plan.reason)
        return null
      }
      return {
        ...m,
        rows: plan.rows.map(([kind, params]) => ({ kind, params })),
      } as Mutation
    }
    case 'apply_offset': {
      // The side plan is the viewport's even-odd profile probe; the reducer
      // reads each source's seed factor instead of re-deriving geometry.
      const sideFactors = Number.isFinite(m.distance)
        ? offsetSideFactors(doc, m.featureId, m.sourceIds)
        : undefined
      return { ...m, sideFactors } as Mutation
    }
    case 'import_dxf': {
      // The DXF parser owns the file contract; the reducer gets parsed rows in
      // the internal `entities` field, exactly as the applier handed them. The
      // reducer is a no-op when the sketch is absent, so a group may add it first.
      let profile
      try {
        profile = parseDxfProfile(
          m.content ?? '',
          lengthUnitOf(doc.length_unit),
          m.layers === undefined ? undefined : { layers: m.layers },
        )
      } catch (error) {
        warn('applyImportDxf: refusing DXF', error)
        return null
      }
      const entities = profile.entities
        .filter(entity => allFinite(entity.params))
        .map(entity => ({ kind: entity.kind, params: entity.params }))
      return {
        type: 'import_dxf',
        featureId: m.featureId,
        ...(m.content !== undefined ? { content: m.content } : {}),
        ...(m.group !== undefined ? { group: m.group } : {}),
        entities,
      } as Mutation
    }
    default:
      return (DEFS_MUTATION_TYPES as readonly Mutation['type'][]).includes(m.type)
        ? resolvedDefsMutation(m as DefsMutation)
        : m
  }
}

/** The `?` B-rep targets the session's context must classify for one apply. */
export function brepOperandsForMutations(mutations: readonly Mutation[]): string[] {
  const operands = new Set<string>()
  const consider = (target: string | undefined): void => {
    if (target !== undefined && classifyBrepOperand(target) !== null) operands.add(target)
  }
  for (const m of mutations) {
    if (m.type === 'add_constraint') {
      for (const target of m.targets) consider(target)
    } else if (m.type === 'move_vertex_with_constraint' || m.type === 'add_entity_with_constraint') {
      consider(m.snapVertexId ?? m.snapEntityRef)
    }
  }
  return [...operands]
}

const DEFS_HANDLERS = Object.fromEntries(
  DEFS_MUTATION_TYPES.map((type) => [
    type,
    (next: PartDoc, m: DefsMutation) => applyPortedMutation(next, resolvedDefsMutation(m)),
  ]),
) as { [K in DefsType]: (next: PartDoc, m: Extract<Mutation, { type: K }>) => void }

function sameMemberMap(a: Record<string, string>, b: Record<string, string>): boolean {
  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  return aKeys.length === bKeys.length && aKeys.every(key => b[key] === a[key])
}

export const mutationHandlers: MutationHandlers = {
  move_vertex: (next, m) =>
    applyMoveVertex(next, m.featureId, m.entityId, m.vertexKey, m.to, m.solvedGeometry),
  move_vertex_with_constraint: (next, m) => applyMoveVertexWithConstraint(next, m),
  move_entity: (next, m) =>
    applyMoveEntity(next, m.featureId, m.entityId, m.delta, m.solvedGeometry),
  move_sketch_group: (next, m) =>
    applyMoveSketchGroup(next, m.featureId, m.members, m.delta, m.solvedGeometry),
  resize_circle: (next, m) =>
    applyResizeCircle(next, m.featureId, m.entityId, m.radius, m.solvedGeometry),
  add_constraint: (next, m) => {
    applyAddConstraint(next, m.featureId, m.kind, m.targets, m.value, m.pos, m.sign, m.id, m.driven, m.hold, m.linear_axis, m.name)
  },
  set_constraint_value: (next, m) =>
    applySetConstraintValue(next, m.featureId, m.constraintId, m.value, m.rescale_about),
  set_constraint_driven: (next, m) =>
    applySetConstraintDriven(next, m.featureId, m.constraintId, m.driven, m.value),
  set_constraint_name: (next, m) => applyPortedMutation(next, m),
  set_constraint_pos: (next, m) =>
    applySetConstraintPos(next, m.featureId, m.constraintId, m.pos),
  set_constraint_sign: (next, m) =>
    applySetConstraintSign(next, m.featureId, m.constraintId, m.sign),
  delete: (next, m) => {
    // The downstream-projection note is computed by the host before the apply
    // (the rows are gone afterwards); the applier's report is for direct tests.
    applyDeleteElements(next, m.targets, m.materialize)
  },
  freeze_projection: (next, m) =>
    applyFreezeProjection(next, m.featureId, m.target, m.mode, m.materialize),
  add_entity: (next, m) =>
    applyAddEntity(next, m.featureId, m.kind, m.params, m.entityId, {
      tangents: m.tangents, tangentScale: m.tangentScale,
    }, m.dimensions, m.construction),
  import_dxf: (next, m) =>
    // The headless runner resolves a `file` id into `content` before the
    // session sees it; the empty fallback keeps a direct caller on the
    // applier's own loud parse refusal.
    applyImportDxf(next, m.featureId, m.content ?? '', m.layers, m.group),
  add_text: (next, m) =>
    applyAddText(next, m.featureId, m),
  add_entity_with_constraint: (next, m) =>
    applyAddEntityWithConstraint(next, m.featureId, m.kind, m.params, m.vertexKey, m.snapVertexId, m.constraintKind, m.snapEntityRef, m.entityId, {
      tangents: m.tangents, tangentScale: m.tangentScale,
    }, m.construction),
  insert_fit_point: (next, m) =>
    applyInsertFitPoint(next, m.featureId, m.entityId, m.index, m.point),
  set_fit_spline_handle: (next, m) =>
    applySetFitSplineHandle(next, m.featureId, m.entityId, m.end, m.handle),
  add_projected_entity: (next, m, ctx) => {
    const source = resolvedQuery(m.source)
    if (source === undefined) throw new Error(UNRESOLVED_PICK)
    // A face source has no single kind: it derives members instead. Every other
    // source still needs the pick-time kind (the drive fills it from a selector).
    if (m.kind === undefined && !isFaceProjectionSource(source)) throw new Error(UNRESOLVED_PROJECTION_KIND)
    // A projection that has never resolved is a state the document must never
    // be given: a body source resolves only against the settled solve, so the
    // host answers before the applier stores the row. A source the document can
    // already judge (a sketch ref, a $ chain) is refused inside the applier.
    if (!isFaceProjectionSource(source) && ctx?.projectionResolves !== undefined) {
      const resolved = ctx.projectionResolves(source, m.featureId)
      if (!resolved.ok) throw new MutationRefusal(resolved.reason)
    }
    const derived = applyAddProjectedEntity(next, m.featureId, m.kind ?? '', source, m.entityId, m.constraintId, {
      faceBoundary: ctx?.projectionBoundary,
      members: m.members,
      excluded: m.excluded,
      construction: m.construction,
    })
    // A face add derives its member ids and constraint id here; handing the
    // enriched mutation back lets the session journal it without editing the
    // caller's object. The recorded id is what keeps a replay's derivation off a
    // collision with rows a freeze left behind. A supplied map the applier
    // replaced with the real one is rewritten too, so a bad step cannot leave a
    // document the loader would refuse.
    if (derived !== undefined && (
      m.constraintId !== derived.constraintId
      || m.members === undefined
      || !sameMemberMap(m.members, derived.members)
    )) {
      return { ...m, constraintId: derived.constraintId, members: derived.members }
    }
  },
  add_rect: (next, m) =>
    applyAddRect(next, m.featureId, m.p0, m.p1, m.p0Ref, m.p1Ref, m.entityIds, m.dimensions, m.construction),
  add_center_rect: (next, m) =>
    applyAddCenterRect(next, m.featureId, m.center, m.corner, m.centerRef, m.cornerRef, m.entityIds, m.dimensions, m.construction),
  add_ngon: (next, m) =>
    applyAddNgon(next, m.featureId, m.center, m.corner, m.sides, m.cornerRef, m.centerRef, m.entityIds, m.dimensions, m.construction),
  add_three_point_arc: (next, m) =>
    applyAddThreePointArc(next, m.featureId, m.start, m.through, m.end, m.startRef, m.endRef, m.entityId, m.construction),
  apply_offset: (next, m) =>
    applyAddOffset(next, m.featureId, m.sourceIds, m.distance),
  mirror_entities: (next, m) =>
    applyMirrorEntities(next, m.featureId, m.sourceIds, m.line),
  fillet_corners: (next, m) =>
    applyFilletCorners(next, m.featureId, m.radius, m.corners),
  split_entity: (next, m) =>
    applySplitEntity(next, m.featureId, m.entityId, m.at),
  trim_entity: (next, m) =>
    applyTrimEntity(next, m.featureId, m.entityId, m.from, m.to),
  extend_entity: (next, m) =>
    applyExtendEntity(next, m.featureId, m.entityId, m.end, m.to, m.by),
  pattern_entities: (next, m) =>
    applyPatternEntities(next, m),
  paste_sketch_entities: (next, m) =>
    applyPasteSketchEntities(next, m),
  toggle_construction: (next, m) =>
    applyToggleConstruction(next, m.targets),
  set_feature_plane: (next, m) => {
    const plane = resolvedPlane(m.plane)
    if (plane === undefined) throw new Error('set_feature_plane needs a plane')
    applyPortedMutation(next, { ...m, plane })
  },
  add_sketch: (next, m) =>
    applyPortedMutation(next, { ...m, plane: resolvedPlane(m.plane) }),
  delete_feature: (next, m) => applyPortedMutation(next, m),
  set_feature_visibility: (next, m) => applyPortedMutation(next, m),
  add_plane: (next, m) => {
    const definition = m.definition === undefined ? undefined : resolvedPlaneDefinition(m.definition)
    // `before` inserts the new plane directly above a feature, the one-step
    // fix for a sketch that names a plane defined after it; the reducer owns it.
    applyPortedMutation(next, { ...m, definition })
  },
  set_plane_definition_field: (next, m) =>
    applyPortedMutation(next, {
      ...m,
      value: resolvedSetterValue(m.type, m.field, m.value) as string | number,
    }),
  rename_feature: (next, m) => applyPortedMutation(next, m),
  toggle_sketch_plane_visibility: (next, m) => applyPortedMutation(next, m),
  toggle_plane_visibility: (next, m) => applyPortedMutation(next, m),
  set_body_visibility: (next, m) => applyPortedMutation(next, m),
  rename_part: (next, m) => applyPortedMutation(next, m),
  set_part_color: (next, m) => applyPortedMutation(next, m),
  set_part_transparency: (next, m) => applyPortedMutation(next, m),
  set_part_metalness: (next, m) => applyPortedMutation(next, m),
  set_part_roughness: (next, m) => applyPortedMutation(next, m),
  set_part_transmission: (next, m) => applyPortedMutation(next, m),
  set_part_finish: (next, m) => applyPortedMutation(next, m),
  // The feature-definition family is the Rust reducer: each entry resolves its
  // picks and forwards the payload.
  ...DEFS_HANDLERS,
  reorder_features: (next, m) => applyPortedMutation(next, m),
  reorder_pick_field: (next, m) => applyPortedMutation(next, m),
  clear_pick_field: (next, m) => applyPortedMutation(next, m),
  set_feature_suppression: (next, m) => applyPortedMutation(next, m),
  set_length_unit: (next, m) => applyPortedMutation(next, m),
  set_view_option: (next, m) => applyPortedMutation(next, m),
  remove_dangling_content: (next, m) => applyPortedMutation(next, m),
  // doc.rollback is written by the rollback mirror in handleMutation, which is
  // the single writer for it; this mutation exists to carry the undo entry and
  // trigger the re-solve. The position payload is advisory: the store owns the
  // position and the mirror copies the store into the doc, so a dispatch must
  // pre-sync the store first (handleUserRollbackChange in Part.tsx does).
  set_rollback: () => {},
  edit_session: () => {},  // undo-only marker; no doc mutation needed
  preview_commit: () => {},  // undo-only label carrier; the entry doc is what matters
}
