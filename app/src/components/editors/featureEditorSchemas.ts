import type { FeatureEditorSchema } from './FeatureEditor'
import type { EditorFieldDef, FieldWrite, ReadonlyFieldDef, TextFieldDef, WriteContext } from './widgets/fieldTypes'
import { schemaBagOf } from './schemaBag'
import {
  normalizeRefList,
  DEFAULT_EXTRUDE_DISTANCE,
  DEFAULT_WRAP_HEIGHT,
} from '@/utils/yamlMutations'
import {
  THREAD_TABLE, nearestThread, matchingThreadEntry, threadName, threadLabel, threadSpecOf,
  DRILL_POINT_ANGLE, type ThreadEntry, type ThreadLike,
} from '@/kernel/threadTable'
import {
  DEFAULT_KNURL, KNURL_PATTERNS, KNURL_PITCHES, knurlSpecOf, knurlText,
} from '@/kernel/markTable'
import { evalExpr } from '@/kernel/evalExpr'
import { MM_PER_LENGTH_UNIT } from '@/utils/lengthUnit'
import { parseSketchLocationRef, parseSketchVertexRef, pickedSketchEntity, entityKindPhrase, noAreaReason } from '@/kernel/features/shared/partRef'
import { isNonPlanarProfileFace, profileRefFamily } from '@/kernel/features/profileRefFamily'
import { ENTITY_BY_KIND } from '@/registry/entityRegistry'
import { circleDrillSiteReason, HOLE_SITE_WORDING, TRANSFORM_SITE_WORDING } from '@/kernel/features/shared/drillSite'
import { pickedVertexSiteReason } from '@/kernel/features/shared/sketchPointSites'
import { instancePointPickRefusal } from '@/kernel/features/shared/pointRefs'
import { sketchDisplayName } from '@/utils/core/displayNames'
import type {
  KnurlPattern, KnurlSpec, MarkSpec, Mutation, PartFeature, SheetView, ThreadSpec,
} from '@/types/cad'
import { resolvePartPickRef, resolveAxisQuery } from '@/utils/query/resolvePartPickRef'
import { planePickRefusal } from '@/utils/query/planePickRefusal'
import { stripSelectionWrapper } from '@/utils/query/selectionId'
import { positive, nonNegative, finite, between } from '@/utils/core/valueRules'
import { arrayCountProblem, MAX_ARRAY_COUNT } from '@/persistence/docSchema'
import { patternSubject } from '@/utils/core/patternSubject'
import { formatSkipList, parseSkipList, SKIP_LIST_TITLE, type SkipEntry } from '@/utils/core/patternSkip'
import { LINEAR_DIRECTION_MODES, LINEAR_DIRECTION_MODE_LABELS } from '@/utils/core/linearPatternModes'
import {
  TRANSFORM_TRANSLATION_KINDS, TRANSFORM_TRANSLATION_KIND_LABELS, isTransformTranslationKind,
  transformTranslationKindOf,
} from '@/utils/core/transformTranslationKinds'
import { solvedNumber } from '@/utils/core/solvedValue'
import { PATTERN_SOURCE_KIND_LIST, isPatternSourceKind } from '@/kernel/features/patternSourceKinds'
import { featureDisplayName } from '@/utils/core/displayNames'
import { DEFAULT_K_FACTOR } from '@/kernel/sheet/defaultKFactor'

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- schema data is a heterogeneous bag of editor values
type SchemaData = Record<string, any>

// An absent operation reads as add. Add and Cut both show Merge Target with an
// empty value allowed: on Add an empty target fuses the first body the new
// material reaches, and on Cut an empty target reaches every body. "(all
// parts)" means "no specific target", never that Add fuses every body.
const showMergeTarget = (d: SchemaData) => d.operation !== 'new'

/** Whether a stored angle asks for a draft. An expression counts as set, the
 *  same rule the drive boundary applies: this schema predicate has no variable
 *  scope to evaluate it with. */
const angleIsSet = (value: unknown): boolean =>
  value !== undefined && value !== null && value !== '' && !(typeof value === 'number' && value === 0)

export const EXTRUDE_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_extrude',
  subKey: 'extrude',
  defaults: { sketch: [], distance: DEFAULT_EXTRUDE_DISTANCE, direction: 'normal' },
  normalize: (raw) => ({ ...raw, sketch: normalizeRefList(raw.sketch) }),
  fields: [
    { type: 'pick', key: 'sketch', label: 'Profile', multi: true,
      addMutationType: 'add_extrude_profile', addValueKey: 'sketchQuery',
      removeMutationType: 'remove_extrude_profile', validatePick: profilePickRefusal,
      emptyText: '(pick profiles)' },
    { type: 'select', key: 'termination', label: 'Termination', default: 'blind',
      options: [
        { value: 'blind', label: 'Blind' },
        { value: 'up_to', label: 'Up to' },
        { value: 'up_to_next', label: 'Up to next' },
        { value: 'through_all', label: 'Through all' },
      ] },
    { type: 'pick', key: 'up_to', label: 'Up to',
      showWhen: (d) => d.termination === 'up_to',
      transform: stripSelectionWrapper, removeValue: undefined,
      emptyText: '(pick plane, point, or face)' },
    // The offset is the stop surface's own offset: positive past the target's
    // material, negative into it. Shown for both up-to modes; a plain blind
    // extrude reads none.
    { type: 'number', key: 'up_to_offset', label: 'Offset', default: 0, quantity: 'length',
      showWhen: (d) => d.termination === 'up_to' || d.termination === 'up_to_next',
      validate: finite },
    // The user's emboss flow: sketch in front of the surface, up to it, tick
    // this and type the signed amount. It builds only the slab between the
    // surface and its offset.
    { type: 'checkbox', key: 'up_to_start', label: 'Emboss',
      showWhen: (d) => d.termination === 'up_to' || d.termination === 'up_to_next',
      isChecked: (d) => d.up_to_start === 'surface',
      getMutation: (checked) => ({ field: 'up_to_start', value: checked ? 'surface' : null }) },
    { type: 'number', key: 'distance', label: 'Distance', default: DEFAULT_EXTRUDE_DISTANCE, quantity: 'length',
      // An absent termination is the blind default, so the distance stays for
      // a document that never wrote the key. A through_all cut stores none.
      showWhen: (d) => (d.termination ?? 'blind') === 'blind', validate: positive,
      directionField: 'direction' },
    { type: 'number', key: 'taper', label: 'Taper', default: 0, quantity: 'angle',
      // A draft is only defined for a one-sided blind sweep: symmetric splits
      // the distance and the other terminations size their own tool. A twist
      // and a taper are refused together, so the field the feature does not use
      // is hidden rather than offered as a losing edit.
      showWhen: (d) => (d.termination ?? 'blind') === 'blind' && d.direction !== 'symmetric' &&
        !angleIsSet(d.twist),
      validate: between(-90, 90) },
    { type: 'number', key: 'twist', label: 'Twist', default: 0, quantity: 'angle',
      // The TOTAL rotation over the distance, right-handed about the travel
      // direction. Same envelope as a draft; the kernel bounds the angle at the
      // loft's section budget, which a finite check here does not restate.
      showWhen: (d) => (d.termination ?? 'blind') === 'blind' && d.direction !== 'symmetric' &&
        !angleIsSet(d.taper),
      validate: finite },
    // Three visible choices beat a dropdown here: Operation decides which side
    // of the material an extrude lands on, so it reads as a value row of its
    // own (the flip on a cut moves the Direction segment beside it).
    { type: 'select', key: 'operation', label: 'Operation', default: 'add', presentation: 'segmented',
      options: [{ value: 'add', label: 'Add' }, { value: 'cut', label: 'Cut' }, { value: 'new', label: 'New' }] },
    { type: 'pick', key: 'merge_target', label: 'Merge Target',
      showWhen: showMergeTarget, transform: resolvePartPickRef, names: 'body', removeValue: undefined,
      emptyText: '(all parts)' },
    { type: 'select', key: 'direction', label: 'Direction', default: 'normal', presentation: 'segmented',
      options: [{ value: 'normal', label: 'Normal' }, { value: 'reverse', label: 'Reverse' }, { value: 'symmetric', label: 'Sym', title: 'Symmetric' }] },
  ],
}

export const REVOLVE_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_revolve',
  subKey: 'revolve',
  defaults: { sketch: [], angle: 360 },
  normalize: (raw) => ({ ...raw, sketch: normalizeRefList(raw.sketch) }),
  fields: [
    { type: 'pick', key: 'sketch', label: 'Profile', multi: true,
      addMutationType: 'add_revolve_profile', addValueKey: 'sketchQuery',
      removeMutationType: 'remove_revolve_profile', validatePick: profilePickRefusal,
      emptyText: '(pick profiles)' },
    { type: 'number', key: 'angle', label: 'Angle', default: 360, quantity: 'angle', validate: positive },
    // Revolve's two value rows mirror extrude's, so the sibling panels do not
    // disagree about how the same two choices are made.
    { type: 'select', key: 'direction', label: 'Direction', default: 'normal', presentation: 'segmented',
      options: [{ value: 'normal', label: 'Normal' }, { value: 'reverse', label: 'Reverse' }, { value: 'symmetric', label: 'Sym', title: 'Symmetric' }] },
    { type: 'select', key: 'operation', label: 'Operation', default: 'add', presentation: 'segmented',
      options: [{ value: 'add', label: 'Add' }, { value: 'cut', label: 'Cut' }, { value: 'new', label: 'New' }] },
    { type: 'pick', key: 'merge_target', label: 'Merge Target',
      showWhen: showMergeTarget, transform: resolvePartPickRef, names: 'body', removeValue: undefined,
      emptyText: '(all parts)' },
    // An axis pick is required: a revolve has no default axis, so an unpicked
    // one is a solve error rather than a silent sweep about world Z. Accepts a
    // straight or circular edge, sketch line or circle/arc, cylinder face on
    // its own axis, or a plane (its normal through its origin).
    { type: 'pick', key: 'axis', label: 'Axis', transform: resolveAxisQuery,
      emptyText: '(pick axis)' },
  ],
}

export const SWEEP_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_sweep',
  subKey: 'sweep',
  defaults: { sketch: [], path: [] },
  normalize: (raw) => ({ ...raw, sketch: normalizeRefList(raw.sketch), path: normalizeRefList(raw.path) }),
  fields: [
    { type: 'pick', key: 'path', label: 'Path', multi: true,
      addMutationType: 'add_sweep_path', addValueKey: 'pathQuery',
      removeMutationType: 'remove_sweep_path', transform: stripSelectionWrapper,
      emptyText: '(pick path)' },
    { type: 'pick', key: 'sketch', label: 'Profile', multi: true,
      addMutationType: 'add_sweep_profile', addValueKey: 'sketchQuery',
      removeMutationType: 'remove_sweep_profile', transform: stripSelectionWrapper,
      validatePick: sketchOnlyProfilePickRefusal,
      emptyText: '(pick profiles)' },
    // Off by default: with it on, each outer loop is a section the path pierces
    // and the body is blended between them, so a same-plane multi-profile sweep
    // keeps its old body until the user opts in.
    { type: 'checkbox', key: 'multisection', label: 'Sections', default: false },
    { type: 'select', key: 'transition', label: 'Corners', default: 'mitre',
      options: [{ value: 'mitre', label: 'Mitre' }, { value: 'round', label: 'Round' }] },
    { type: 'select', key: 'operation', label: 'Operation', default: 'add',
      options: [{ value: 'add', label: 'Add' }, { value: 'cut', label: 'Cut' }, { value: 'new', label: 'New' }] },
    { type: 'pick', key: 'merge_target', label: 'Merge Target',
      showWhen: showMergeTarget, transform: resolvePartPickRef, names: 'body', removeValue: undefined,
      emptyText: '(all parts)' },
  ],
}

/** Fillet/chamfer edge gate: the modifier re-finds its edges through the named
 *  `?` query, so a topo-fallback edge (`@body_ex1/edge/3`) is refused at the
 *  chip. A `?` face query is accepted on purpose: the kernel expands it to that
 *  face's edges. The refusal is split by what was picked, so a misclicked plane
 *  or body reads as the wrong kind instead of as an edge with no name. */
const namedEdgePickRefusal = (id: string): string | null => {
  if (id.startsWith('?')) return null
  return /^@[^/]+\/edge\/\d+$/.test(id) ? 'this edge has no named query' : 'pick an edge'
}

/** The edge flange's Edges gate: outline edge queries and straight sketch
 *  lines are admitted; an arc or spline is refused by name at the click, the
 *  same sentence the leaf would build with. */
export const edgeFlangePickRefusal = (
  id: string,
  features?: readonly PartFeature[],
): string | null => {
  if (id.startsWith('?')) return null
  if (/^@[^/]+\/edge\/\d+$/.test(id)) return 'this edge has no named query'
  if (!id.startsWith('entity:') && !id.startsWith('vertex:') && !id.startsWith('@')) {
    return 'pick an edge or a sketch line'
  }
  if (id.startsWith('vertex:')) return 'a flange runs along a straight line'
  if (features === undefined) return null
  const sketchIds = new Set(features.filter((feature) => feature.kind === 'sketch').map((feature) => feature.id))
  const location = parseSketchLocationRef(id, sketchIds)
  if (location === null) return 'pick an edge or a sketch line'
  if (location.kind === 'vertex') return 'a flange runs along a straight line'
  if (location.kind === 'sketch') return 'pick an edge or a sketch line'
  const sketch = features.find((feature) => feature.id === location.sketchId)
  if (sketch === undefined || sketch.kind !== 'sketch') return 'pick an edge or a sketch line'
  const entity = sketch.entities?.find((candidate) => candidate.id === location.entityId)
  if (entity === undefined) return null
  return entity.kind === 'line' ? null : 'a flange runs along a straight line'
}

export const FILLET_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_fillet',
  subKey: 'fillet',
  defaults: { edges: [], radius: 1 },
  fields: [
    { type: 'pick', key: 'edges', label: 'Edges', multi: true,
      addMutationType: 'add_fillet_edge', addValueKey: 'edgeQuery',
      removeMutationType: 'remove_fillet_edge',
      validatePick: namedEdgePickRefusal,
      emptyText: '(pick edges)' },
    { type: 'number', key: 'radius', label: 'Radius', default: 1, quantity: 'length', validate: positive },
  ],
}

export const CHAMFER_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_chamfer',
  subKey: 'chamfer',
  defaults: { edges: [], distance: 1, kind: 'distance', angle: 45, distance2: 1, reverse: false },
  // A two_distance doc authored without a second leg builds symmetric on
  // `distance`; show that same value so the field cannot disagree with the
  // kernel before the user types one.
  normalize: (raw) => raw.kind === 'two_distance' && (raw.distance2 === undefined || raw.distance2 === null)
    ? { ...raw, distance2: raw.distance ?? 1 }
    : raw,
  fields: [
    { type: 'pick', key: 'edges', label: 'Edges', multi: true,
      addMutationType: 'add_chamfer_edge', addValueKey: 'edgeQuery',
      removeMutationType: 'remove_chamfer_edge',
      validatePick: namedEdgePickRefusal,
      emptyText: '(pick edges)' },
    { type: 'select', key: 'kind', label: 'Kind', default: 'distance',
      options: [
        { value: 'distance', label: 'Distance' },
        { value: 'two_distance', label: 'Two distances' },
        { value: 'angle_distance', label: 'Angle + Distance' },
      ] },
    { type: 'number', key: 'distance', label: 'Distance', default: 1, quantity: 'length', validate: positive },
    { type: 'number', key: 'distance2', label: 'Distance 2', default: 1, quantity: 'length',
      showWhen: (d) => d.kind === 'two_distance', validate: positive },
    { type: 'number', key: 'angle', label: 'Angle', default: 45, quantity: 'angle',
      showWhen: (d) => d.kind === 'angle_distance', validate: positive },
    // Both asymmetric kinds measure `distance` on one face. A plain distance
    // chamfer is symmetric, so the checkbox stays hidden rather than lying.
    { type: 'checkbox', key: 'reverse', label: 'Reverse', default: false,
      showWhen: (d) => d.kind === 'two_distance' || d.kind === 'angle_distance' },
  ],
}

/** A face pick query: the `?` wire form with a face type restriction, so an
 *  edge query (`:edge`/`:straightedge`) or a vertex is refused, not silently
 *  accepted as a face. */
const FACE_QUERY = /:(flatface|cylinderface|coneface|sphereface|torusface|face)$/
const isFaceQuery = (id: string): boolean => id.startsWith('?') && FACE_QUERY.test(id)

/** A face field's pick rule: null for a named face query, otherwise the reason
 *  the pick is refused. The reasons are split by what the user picked, because
 *  they are shown: a topo-fallback face has no name to persist, a `?` edge or
 *  vertex query is the wrong kind of element, and anything else (a plane, a
 *  whole body, a sketch element) is not a face at all. */
const facePickRefusal = (id: string): string | null => {
  if (!id.startsWith('?')) {
    return /^@[^/]+\/(?:face|tri)\/\d+$/.test(id) ? 'this face has no named query' : 'pick a face'
  }
  return isFaceQuery(id) ? null : 'pick a face, not an edge or vertex'
}

export const DELETE_FACE_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_delete_face',
  subKey: 'delete_face',
  defaults: { faces: [] },
  fields: [
    // Any face is accepted at the chip: the kernel refuses what it cannot heal
    // (a non-analytic neighbour, a pick that cannot close the gap) and reports it
    // in failed_faces. Edges, vertices and bodies are refused here by the type
    // restriction, as the shell's face field does.
    { type: 'pick', key: 'faces', label: 'Faces', multi: true,
      addMutationType: 'add_delete_face_ref', addValueKey: 'faceQuery',
      removeMutationType: 'remove_delete_face_ref',
      validatePick: facePickRefusal,
      emptyText: '(pick faces)' },
  ],
}

export const SHELL_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_shell',
  subKey: 'shell',
  defaults: { faces: [], thickness: 1, direction: 'inward' },
  fields: [
    { type: 'pick', key: 'faces', label: 'Open Faces', multi: true,
      addMutationType: 'add_shell_face', addValueKey: 'faceQuery',
      removeMutationType: 'remove_shell_face',
      validatePick: facePickRefusal,
      emptyText: '(pick open faces)' },
    { type: 'number', key: 'thickness', label: 'Thickness', default: 1, validate: positive, quantity: 'length' },
    { type: 'select', key: 'direction', label: 'Direction', default: 'inward',
      options: [{ value: 'inward', label: 'Inward' }, { value: 'outward', label: 'Outward' }] },
    { type: 'select', key: 'join', label: 'Corners', default: 'sharp',
      options: [{ value: 'sharp', label: 'Sharp' }, { value: 'arc', label: 'Round' }] },
    // No face names the body for a closed hollow, so the body pick is the only
    // way to choose it; it is shown only when the opening list is empty.
    { type: 'pick', key: 'source_body', label: 'Part',
      showWhen: (d) => (Array.isArray(d.faces) ? d.faces.length : 0) === 0,
      transform: resolvePartPickRef, names: 'body', emptyText: '(pick part)' },
  ],
}

// The height is a magnitude: add raises the footprint, cut sinks it.
export const WRAP_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_wrap',
  subKey: 'wrap',
  defaults: { sketch: '', height: DEFAULT_WRAP_HEIGHT, operation: 'add' },
  fields: [
    { type: 'pick', key: 'sketch', label: 'Profile', transform: stripSelectionWrapper,
      validatePick: sketchOnlyProfilePickRefusal,
      emptyText: '(pick profile)' },
    // Two picks and a number: the target's own axis is the datum, so there is
    // nothing to place. The kernel refuses a planar or freeform face by name;
    // the chip only insists on a named face.
    { type: 'pick', key: 'target', label: 'Target face', validatePick: facePickRefusal, removeValue: undefined,
      emptyText: '(pick cylinder, cone, sphere or torus face)' },
    { type: 'number', key: 'height', label: 'Height', default: DEFAULT_WRAP_HEIGHT, quantity: 'length', validate: positive },
    { type: 'select', key: 'operation', label: 'Operation', default: 'add',
      options: [{ value: 'add', label: 'Add' }, { value: 'cut', label: 'Cut' }, { value: 'new', label: 'New' }] },
    { type: 'pick', key: 'merge_target', label: 'Merge Target',
      showWhen: showMergeTarget, transform: resolvePartPickRef, names: 'body', removeValue: undefined,
      emptyText: '(all parts)' },
  ],
}

export const MOVE_FACE_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_move_face',
  subKey: 'move_face',
  defaults: { faces: [], distance: 5 },
  fields: [
    { type: 'pick', key: 'faces', label: 'Faces', multi: true,
      addMutationType: 'add_move_face_ref', addValueKey: 'faceQuery',
      removeMutationType: 'remove_move_face_ref',
      // The face's surface kind is a kernel classification, so every analytic
      // kind is accepted at the chip and only a bare `:face` (a B-spline or an
      // unknown surface) is refused, never sampled from triangles. A face the
      // kernel refuses is reported, not dropped. The refusal reason names the
      // rule: the user who picked a freeform face reads which kinds move, not
      // a bogus claim about its query.
      validatePick: (id) => {
        const reason = facePickRefusal(id)
        if (reason !== null) return reason
        return id.endsWith(':face')
          ? 'move face only moves analytic faces (plane, cylinder, cone, sphere, torus)'
          : null
      },
      emptyText: '(pick faces)' },
    // Signed: positive adds material, negative removes, 0 is the identity, so
    // there is no `> 0` validator (the kernel refuses a non-finite value).
    { type: 'number', key: 'distance', label: 'Distance', default: 5, quantity: 'length' },
  ],
}

export const BOOLEAN_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_boolean',
  subKey: 'boolean',
  defaults: { operation: 'union', target: '', tools: [] },
  fields: [
    { type: 'select', key: 'operation', label: 'Operation', default: 'union', presentation: 'tabs',
      options: [{ value: 'union', label: 'Union' }, { value: 'subtract', label: 'Subtract' }, { value: 'intersect', label: 'Intersect' }] },
    // Every operation shows the same Target then Tools fields. The boolean's
    // empty chips carry no placeholder text: the armed chip is the hint.
    { type: 'pick', key: 'target', label: 'Target', names: 'body' },
    { type: 'pick', key: 'tools', label: 'Tools', multi: true, names: 'body',
      addMutationType: 'add_boolean_tool', addValueKey: 'tool',
      removeMutationType: 'remove_boolean_tool', removeKey: 'tool', removeValueIsIndex: false },
    { type: 'number', key: 'clearance', label: 'Clearance', default: 0, quantity: 'length',
      showWhen: (d) => d.operation === 'subtract', validate: finite },
    { type: 'checkbox', key: 'keep_tools', label: 'Keep tools', default: false },
  ],
}

// The tapped depth a through hole starts from when "Full depth" is
// unchecked: it stores no depth to copy, so any positive value is a start.
const THREAD_DEPTH_FALLBACK = 10

/**
 * The hole location pick's own rule: a point or vertex is a drill site, a
 * whole-sketch ref drills the points in it, but a picked circle is a profile
 * and a sketch below the hole cannot be referenced. Refusing them here keeps
 * the solve from receiving a ref it can only reject, and names the extrude cut
 * that removes the same cylinder (after clearing the flag when the circle is
 * construction). A `?` area pick that narrows to one circle is the same gesture
 * as a curve pick, so it is refused here too.
 */
function holeSketchPickRefusal(
  selectionId: string,
  features?: readonly PartFeature[],
  data?: SchemaData,
  featureId?: string,
): string | null {
  if (features === undefined) return null
  const sketchIds = new Set(features.filter((feature) => feature.kind === 'sketch').map((feature) => feature.id))
  if (featureId !== undefined) {
    const hostAt = features.findIndex((feature) => feature.id === featureId)
    const location = parseSketchLocationRef(selectionId, sketchIds)
    if (hostAt >= 0 && location !== null) {
      const sketchAt = features.findIndex((feature) => feature.id === location.sketchId)
      if (sketchAt > hostAt && features[sketchAt]?.kind === 'sketch') {
        return `${sketchDisplayName(location.sketchId, features)} is defined below this hole; ` +
          'move it above this feature'
      }
    }
  }
  const vertex = parseSketchVertexRef(selectionId)
  const picked = pickedSketchEntity(selectionId, sketchIds)
  if (picked !== null) {
    const sketch = features.find((feature) => feature.id === picked.sketchId)
    if (sketch?.kind === 'sketch') {
      if (vertex !== null) {
        const reason = pickedVertexSiteReason(
          sketch.entities ?? [],
          picked.sketchId,
          vertex.eid,
          vertex.sub,
          HOLE_SITE_WORDING,
          { sketch, features },
        )
        if (reason !== null) return reason
      } else {
        const entity = sketch.entities?.find((candidate) => candidate.id === picked.entityId)
        if (entity?.kind === 'circle') {
          return circleDrillSiteReason(
            picked.sketchId, picked.entityId, entity.construction === true, HOLE_SITE_WORDING,
            { sketch, features },
          )
        }
      }
    }
  }
  // All locations must lie on one sketch: the drill axis and plane come from
  // that sketch. The batch data already carries the held refs plus this
  // arrival, so a mixed lasso or a second-sketch click is refused before it is
  // written.
  const held = Array.isArray(data?.sketch)
    ? data.sketch.filter((ref: unknown): ref is string => typeof ref === 'string' && ref !== '')
    : typeof data?.sketch === 'string' && data.sketch !== '' ? [data.sketch] : []
  let firstSketchId: string | null = null
  for (const ref of [...held, selectionId]) {
    const location = parseSketchLocationRef(ref, sketchIds)
    if (location === null) continue
    if (firstSketchId === null) firstSketchId = location.sketchId
    else if (location.sketchId !== firstSketchId) {
      return `locations must all be on ${sketchDisplayName(firstSketchId, features)}`
    }
  }
  return null
}

/**
 * The profile pick's own rule: a click on a sketch curve means "what this curve
 * encloses", so a kind that can never close on its own is refused at the chip
 * instead of being stored for the build to reject later. The verdict is the
 * registry's `closesAlone` fact, not a list here: a circle and an ellipse always
 * close, a line, an arc and a point never do, and whether a spline closes is a
 * solve fact so the build stays its judge. A `?` area pick that narrows to one
 * open entity is the same gesture as a curve pick and gets the same verdict; a
 * whole-sketch ref and a region bounded by several entities are untouched.
 *
 * It also gates the two things the build refuses without a solve: a face from
 * the other family than the chips already held (the build only has one profile
 * route), and a face whose query names a non-planar surface. Both families come
 * from the kernel classifier the build uses, so the chip and the build cannot
 * disagree about what a ref means. Whether several flat faces are parallel is
 * a solve fact and stays with the build. Every reason names the rule, never an
 * id: the user just clicked the element, so the next gesture is the fix.
 */
export function profilePickRefusal(
  selectionId: string,
  features?: readonly PartFeature[],
  data?: SchemaData,
  _featureId?: string,
  options: { sketchOnly?: boolean } = {},
): string | null {
  const family = profileRefFamily(selectionId)
  if (options.sketchOnly === true && family === 'part') {
    return 'a picked part face or edge cannot be a profile here; pick a sketch area'
  }
  // The surface kind rides in the query; a bare `:face` carries no kind and is
  // left to the build, but an explicit curved kind is refused here.
  if (isNonPlanarProfileFace(selectionId)) {
    return 'a profile face must be flat; pick a flat face or a sketch area'
  }
  const held = heldProfileRefs(data?.sketch)
  const partHeld = held.some((value) => profileRefFamily(value) === 'part')
  const sketchHeld = held.some((value) => profileRefFamily(value) === 'sketch')
  if (family === 'part' && sketchHeld) {
    return 'the profile already holds sketch areas; a part face cannot join them. ' +
      'Clear the profile to switch to part faces.'
  }
  if (family === 'sketch' && partHeld) {
    return 'the profile already holds part faces; a sketch area cannot join them. ' +
      'Clear the profile to switch to sketch areas.'
  }
  if (features === undefined) return null
  const sketchIds = new Set(features.filter((feature) => feature.kind === 'sketch').map((feature) => feature.id))
  const picked = pickedSketchEntity(selectionId, sketchIds)
  if (picked === null) return null
  const sketch = features.find((feature) => feature.id === picked.sketchId)
  const entity = sketch?.kind === 'sketch'
    ? sketch.entities?.find((candidate) => candidate.id === picked.entityId)
    : undefined
  if (entity === undefined || ENTITY_BY_KIND.get(entity.kind)?.closesAlone !== 'never') return null
  const phrase = entityKindPhrase(entity.kind)
  return phrase === null ? null : noAreaReason(phrase)
}

/** The field's own stored values, whatever shape the form handed over. */
function heldProfileRefs(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((ref): ref is string => typeof ref === 'string' && ref !== '')
  return typeof value === 'string' && value !== '' ? [value] : []
}

/**
 * Sweep and wrap refuse every picked face or edge at build time, not just the
 * curved ones, so their chips apply the same family gate on top of the shared
 * profile rule.
 */
export function sketchOnlyProfilePickRefusal(
  selectionId: string,
  features?: readonly PartFeature[],
  data?: SchemaData,
): string | null {
  return profilePickRefusal(selectionId, features, data, undefined, { sketchOnly: true })
}

// ─── thread size controls shared by the hole and the surface mark ───

const DEFAULT_THREAD: ThreadSpec = { nominal: 6, pitch: 1 }

function threadSpecOfRaw(raw: unknown): ThreadSpec | null {
  if (raw === null || typeof raw !== 'object') return null
  const spec = raw as Partial<ThreadSpec>
  const nominal = Number(spec.nominal)
  const pitch = Number(spec.pitch)
  if (!Number.isFinite(nominal) || !Number.isFinite(pitch)) return null
  const name = typeof spec.name === 'string' && spec.name !== '' ? spec.name : undefined
  return name === undefined ? { nominal, pitch } : { nominal, pitch, name }
}

function threadSpecOfMark(raw: unknown): ThreadSpec | null {
  if (raw === null || typeof raw !== 'object') return null
  const mark = raw as Partial<ThreadSpec> & { type?: unknown }
  if (mark.type !== 'thread') return null
  return threadSpecOfRaw(mark)
}

function knurlSpecOfMark(raw: unknown): KnurlSpec | null {
  return knurlSpecOf(raw)
}

function markKind(raw: unknown): 'thread' | 'knurl' {
  return raw !== null && typeof raw === 'object' && (raw as { type?: unknown }).type === 'knurl'
    ? 'knurl'
    : 'thread'
}

function markWithThread(spec: ThreadSpec): MarkSpec {
  return {
    type: 'thread',
    nominal: spec.nominal,
    pitch: spec.pitch,
    ...(spec.name !== undefined && { name: spec.name }),
  }
}

function markWithKnurl(spec: KnurlSpec): MarkSpec {
  return {
    type: 'knurl',
    pattern: spec.pattern,
    pitch: spec.pitch,
    ...(spec.name !== undefined && { name: spec.name }),
  }
}

function currentKnurl(d: SchemaData): KnurlSpec {
  return knurlSpecOfMark(d.mark) ?? DEFAULT_KNURL
}

function writeKnurl(spec: KnurlSpec): FieldWrite {
  return { field: 'mark', value: markWithKnurl(spec) }
}

function writeKnurlPattern(pattern: string, d: SchemaData): FieldWrite {
  return writeKnurl({ ...currentKnurl(d), pattern: pattern as KnurlPattern })
}

function writeKnurlPitch(value: number | string, d: SchemaData, context: WriteContext): FieldWrite {
  const resolved = typeof value === 'number' ? value : evalExpr(String(value), context.variables)
  if (!Number.isFinite(resolved)) return writeKnurl(currentKnurl(d))
  return writeKnurl({ ...currentKnurl(d), pitch: resolved })
}

function writeKnurlName(value: string, d: SchemaData): FieldWrite {
  const name = value.trim()
  const current = currentKnurl(d)
  return writeKnurl({
    pattern: current.pattern,
    pitch: current.pitch,
    ...(name !== '' && { name }),
  })
}

function writeKnurlOwnName(checked: boolean, d: SchemaData): FieldWrite {
  const current = currentKnurl(d)
  if (!checked) {
    return writeKnurl({ pattern: current.pattern, pitch: current.pitch })
  }
  return writeKnurl({
    pattern: current.pattern,
    pitch: current.pitch,
    name: current.name ?? knurlText(current),
  })
}

type ThreadHost = 'hole' | 'surface_mark'

function threadWrite(host: ThreadHost, spec: ThreadSpec): FieldWrite {
  return host === 'hole'
    ? { field: 'thread', value: spec }
    : { field: 'mark', value: markWithThread(spec) }
}

/** The list's selected text for a stored thread: its matching table entry only
 *  when the stored name matches that entry's (an unnamed spec matches an
 *  unnamed entry), else `Own size` (no name) or `Own name` (a name present). */
function threadSizeValue(spec: ThreadSpec): string {
  const entry = matchingThreadEntry(spec)
  if (entry !== null && spec.name === entry.name) return threadName(entry)
  if (spec.name !== undefined) return 'own_name'
  return 'own_size'
}

const THREAD_SIZE_OPTIONS = [
  ...THREAD_TABLE.map((entry) => ({ value: threadName(entry), label: threadLabel(entry) })),
  { value: 'own_size', label: 'Own size' },
  { value: 'own_name', label: 'Own name' },
]

function writeThreadSize(
  host: ThreadHost,
  option: string,
  current: ThreadSpec,
  context: WriteContext,
): FieldWrite | FieldWrite[] {
  const entry = THREAD_TABLE.find((candidate) => threadName(candidate) === option)
  if (entry !== undefined) {
    const writes: FieldWrite[] = [threadWrite(host, threadSpecOf(entry))]
    if (host === 'hole') {
      writes.push({ field: 'diameter', value: entry.tapDrill / MM_PER_LENGTH_UNIT[context.lengthUnit] })
    }
    return writes
  }
  if (option === 'own_name') {
    return threadWrite(host, {
      nominal: current.nominal,
      pitch: current.pitch,
      name: current.name ?? threadName(current),
    })
  }
  return threadWrite(host, { nominal: current.nominal, pitch: current.pitch })
}

function writeThreadNumber(
  host: ThreadHost,
  field: 'nominal' | 'pitch',
  value: number | string,
  current: ThreadSpec,
  context: WriteContext,
): FieldWrite {
  const resolved = typeof value === 'number' ? value : evalExpr(String(value), context.variables)
  if (!Number.isFinite(resolved)) return threadWrite(host, current)
  const entry = matchingThreadEntry(current)
  // A name a table entry gave is wrong once a number changes; one the user
  // typed stays.
  const name = entry !== null && current.name === entry.name ? undefined : current.name
  return threadWrite(host, {
    nominal: field === 'nominal' ? resolved : current.nominal,
    pitch: field === 'pitch' ? resolved : current.pitch,
    ...(name !== undefined && { name }),
  })
}

function writeThreadName(host: ThreadHost, value: string, current: ThreadSpec): FieldWrite {
  const name = value.trim()
  return threadWrite(host, {
    nominal: current.nominal,
    pitch: current.pitch,
    ...(name !== '' && { name }),
  })
}

/** The size, number and name controls both cards offer. `specOf` reads the
 *  stored spec, and `prefix` keeps the hole's own bore diameter distinct. */
function threadControls(
  host: ThreadHost,
  specOf: (data: SchemaData) => ThreadSpec,
  showWhen: (data: SchemaData) => boolean,
): EditorFieldDef[] {
  const prefix = host === 'hole' ? '_thread_' : '_mark_'
  const diameterKey = `${prefix}diameter`
  const pitchKey = `${prefix}pitch`
  return [
    {
      type: 'select', key: `${prefix}size`, label: 'Size',
      showWhen,
      valueFrom: (d) => threadSizeValue(specOf(d)),
      getMutation: (option, d, context) => writeThreadSize(host, option, specOf(d), context),
      options: THREAD_SIZE_OPTIONS,
    },
    {
      type: 'number', key: `${prefix}diameter`, label: host === 'hole' ? 'Thread dia.' : 'Diameter',
      showWhen, quantity: 'none', validate: positive,
      validateWith: (v, d) => (v > Number(d[pitchKey]) ? null : 'must be larger than the pitch'),
      getMutation: (value, d, context) => writeThreadNumber(host, 'nominal', value, specOf(d), context),
    },
    {
      type: 'number', key: `${prefix}pitch`, label: host === 'hole' ? 'Thread pitch' : 'Pitch',
      showWhen, quantity: 'none', validate: positive,
      validateWith: (v, d) => (v < Number(d[diameterKey]) ? null : 'must be smaller than the diameter'),
      getMutation: (value, d, context) => writeThreadNumber(host, 'pitch', value, specOf(d), context),
    },
    {
      type: 'text', key: `${prefix}name`, label: 'Name',
      // Only the Own name entry opens the name field: a named table entry
      // already carries its name without offering it for editing.
      showWhen: (d) => showWhen(d) && threadSizeValue(specOf(d)) === 'own_name',
      getMutation: (value, d) => writeThreadName(host, value, specOf(d)),
    },
  ]
}

function withThreadDraftData(raw: SchemaData, spec: ThreadSpec | null): SchemaData {
  return {
    ...raw,
    _thread_diameter: spec?.nominal ?? DEFAULT_THREAD.nominal,
    _thread_pitch: spec?.pitch ?? DEFAULT_THREAD.pitch,
    _thread_name: spec?.name ?? '',
    _mark_diameter: spec?.nominal ?? DEFAULT_THREAD.nominal,
    _mark_pitch: spec?.pitch ?? DEFAULT_THREAD.pitch,
    _mark_name: spec?.name ?? '',
  }
}

function withMarkDraftData(raw: SchemaData, mark: MarkSpec): SchemaData {
  const thread = mark.type === 'thread' ? mark : null
  const knurl = mark.type === 'knurl' ? mark : null
  return {
    ...raw,
    ...withThreadDraftData({}, thread),
    _mark_type: mark.type,
    _knurl_pattern: knurl?.pattern ?? DEFAULT_KNURL.pattern,
    _knurl_pitch: knurl?.pitch ?? DEFAULT_KNURL.pitch,
    _knurl_name: knurl?.name ?? '',
  }
}

export const HOLE_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_hole',
  subKey: 'hole',
  defaults: { sketch: [], diameter: 10, depth_mode: 'blind', depth: 20, direction: 'reverse', style: 'simple' },
  normalize: (raw) => withThreadDraftData(
    { ...raw, sketch: normalizeRefList(raw.sketch) },
    threadSpecOfRaw(raw.thread),
  ),
  fields: [
    { type: 'pick', key: 'sketch', label: 'Locations', multi: true,
      addMutationType: 'add_hole_location', addValueKey: 'locationQuery',
      removeMutationType: 'remove_hole_location',
      validatePick: holeSketchPickRefusal,
      emptyText: '(pick points)' },
    { type: 'number', key: 'diameter', label: 'Diameter', default: 10, validate: positive, quantity: 'length' },
    { type: 'select', key: 'depth_mode', label: 'Depth mode', default: 'blind',
      options: [{ value: 'blind', label: 'Blind' }, { value: 'through_all', label: 'Through All' }] },
    { type: 'number', key: 'depth', label: 'Depth', default: 20,
      showWhen: (d) => d.depth_mode === 'blind', validate: positive, quantity: 'length' },
    { type: 'select', key: 'direction', label: 'Direction', default: 'reverse',
      options: [{ value: 'normal', label: 'Normal' }, { value: 'reverse', label: 'Reverse' }] },
    // A widened mouth: the counterbore is a flat-bottomed step, the countersink
    // a cone. Both share `cb_diameter` (the wide mouth diameter); `cb_depth` is
    // the step depth and `cs_angle` the countersink's included angle.
    { type: 'select', key: 'style', label: 'Style', default: 'simple',
      options: [{ value: 'simple', label: 'Simple' }, { value: 'counterbore', label: 'Counterbore' }, { value: 'countersink', label: 'Countersink' }] },
    { type: 'number', key: 'cb_diameter', label: 'Mouth dia.', default: 16,
      showWhen: (d) => d.style != null && d.style !== 'simple', validate: positive, quantity: 'length' },
    { type: 'number', key: 'cb_depth', label: 'Step depth', default: 3,
      showWhen: (d) => d.style === 'counterbore', validate: positive, quantity: 'length' },
    { type: 'number', key: 'cs_angle', label: 'Cone angle', default: 90,
      showWhen: (d) => d.style === 'countersink', validate: between(0, 180), quantity: 'angle' },
    // A blind hole's bottom: flat, or the cone a twist drill leaves. A through
    // hole has no bottom, so both fields hide there.
    { type: 'select', key: 'tip', label: 'Bottom', default: 'flat',
      showWhen: (d) => d.depth_mode === 'blind',
      options: [{ value: 'flat', label: 'Flat' }, { value: 'drill_point', label: 'Drill point' }] },
    { type: 'number', key: 'tip_angle', label: 'Point angle', default: DRILL_POINT_ANGLE,
      showWhen: (d) => d.depth_mode === 'blind' && d.tip === 'drill_point', validate: between(0, 180), quantity: 'angle' },
    // The cosmetic thread: metadata shown on the bore. The checkbox writes (or
    // clears) the whole spec, and the shared size controls edit its numbers and
    // optional name. Picking a table entry also sets the bore to its tap drill:
    // a thread on a bore of its own nominal has nowhere to show. The user can
    // still change the diameter afterwards.
    { type: 'checkbox', key: '_threaded', label: 'Threaded', default: false,
      isChecked: (d) => d.thread != null,
      getMutation: (checked, d, context) => checked
        ? threadWrites(nearestThread(boreInMillimetres(d, context)), context)
        : { field: 'thread', value: null } },
    ...threadControls(
      'hole',
      (d) => threadSpecOfRaw(d.thread) ?? DEFAULT_THREAD,
      (d) => d._threaded === true || d.thread != null,
    ),
    // The tapped depth (drill 20, tap 15). The number widget has no empty
    // state, so "the whole bore" (no thread_depth stored) is its own checkbox:
    // checking it clears the field, unchecking seeds the blind depth so the
    // user edits down from a value that changes nothing yet.
    { type: 'checkbox', key: '_thread_full', label: 'Full depth', default: true,
      showWhen: (d) => d.thread != null,
      isChecked: (d) => d.thread_depth == null,
      getMutation: (checked, d) => ({
        field: 'thread_depth',
        value: checked ? null : threadDepthSeed(d),
      }) },
    { type: 'number', key: 'thread_depth', label: 'Thread depth', default: THREAD_DEPTH_FALLBACK,
      showWhen: (d) => d.thread != null && d.thread_depth != null, validate: positive, quantity: 'length' },
  ],
}

/** The value unchecking "Full depth" writes: the blind depth (the same
 *  tapped run the checkbox showed), else the fallback. */
function threadDepthSeed(d: SchemaData): number | string {
  if (d.depth_mode !== 'through_all' && (typeof d.depth === 'number' || typeof d.depth === 'string') && d.depth !== '') {
    return d.depth
  }
  return THREAD_DEPTH_FALLBACK
}

/** The hole's current diameter in the thread table's millimetres. */
function boreInMillimetres(d: SchemaData, { lengthUnit, variables }: WriteContext): number {
  const diameter = evalExpr(String(d.diameter ?? HOLE_SCHEMA.defaults.diameter), variables)
  return diameter * MM_PER_LENGTH_UNIT[lengthUnit]
}

/** What picking a thread writes: the doc's spec of the table entry, and its tap
 *  drill as the bore, in the document's unit. */
function threadWrites(entry: ThreadEntry, { lengthUnit }: WriteContext): FieldWrite[] {
  const spec: ThreadLike = threadSpecOf(entry)
  return [
    { field: 'thread', value: spec },
    { field: 'diameter', value: entry.tapDrill / MM_PER_LENGTH_UNIT[lengthUnit] },
  ]
}

function solvedSurfaceMarkProposal(solved: unknown): ThreadSpec | null {
  const reports = (solved as { surface_mark?: { faces?: Array<{ proposed?: unknown }> } } | null)
    ?.surface_mark?.faces
  const first = Array.isArray(reports) ? reports[0] : undefined
  return first === undefined ? null : threadSpecOfRaw(first.proposed)
}

const KNURL_PATTERN_OPTIONS = KNURL_PATTERNS.map(entry => ({
  value: entry.value,
  label: entry.label,
}))

function markDraft(raw: unknown): MarkSpec {
  const knurl = knurlSpecOfMark(raw)
  if (knurl !== null) return markWithKnurl(knurl)
  const thread = threadSpecOfMark(raw) ?? DEFAULT_THREAD
  return markWithThread(thread)
}

const cylinderFacePickRefusal = (id: string): string | null => {
  const reason = facePickRefusal(id)
  if (reason !== null) return reason
  for (const bad of ['flatface', 'coneface', 'sphereface', 'torusface']) {
    if (id.includes(':' + bad)) return 'a surface mark sits on cylinder faces only'
  }
  if (id.endsWith(':face')) return 'a surface mark sits on cylinder faces only'
  return null
}

/** The surface mark card's fields: picked cylinder faces, the Thread | Knurl
 *  choice at the top, the chosen mark's controls, and the run length. Detected
 *  side comes from the last solve. */
export const SURFACE_MARK_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_surface_mark',
  subKey: 'surface_mark',
  defaults: {
    faces: [],
    full_length: true,
    length: 10,
    reverse: false,
    mark: { type: 'thread', nominal: DEFAULT_THREAD.nominal, pitch: DEFAULT_THREAD.pitch },
  },
  normalize: (raw) => {
    const mark = markDraft(raw.mark)
    return withMarkDraftData({
      ...raw,
      faces: normalizeRefList(raw.faces),
      mark,
    }, mark)
  },
  fields: [
    { type: 'select', key: '_mark_type', label: 'Type', presentation: 'tabs',
      default: 'thread',
      valueFrom: (d) => markKind(d.mark),
      options: [{ value: 'thread', label: 'Thread' }, { value: 'knurl', label: 'Knurl' }],
      getMutation: (option) => ({
        field: 'mark',
        value: option === 'knurl' ? markWithKnurl(DEFAULT_KNURL) : markWithThread(DEFAULT_THREAD),
      }) },
    { type: 'pick', key: 'faces', label: 'Faces', multi: true,
      addMutationType: 'add_surface_mark_face', addValueKey: 'faceQuery',
      removeMutationType: 'remove_surface_mark_face',
      validatePick: cylinderFacePickRefusal,
      emptyText: '(pick cylinder faces)' },
    { type: 'readonly', key: '_detected', label: 'Detected', quantity: 'none',
      value: (solved) => {
        const reports = (solved as { surface_mark?: { faces?: Array<{ external?: boolean; diameter?: number }> } } | null)
          ?.surface_mark?.faces
        if (!Array.isArray(reports) || reports.length === 0) return null
        return reports.map((report) => {
          const side = report.external === true ? 'Shaft' : 'Bore'
          return typeof report.diameter === 'number' ? `${side}, ${Math.round(report.diameter * 1e3) / 1e3} mm` : side
        }).join('; ')
      } },
    ...threadControls(
      'surface_mark',
      (d) => threadSpecOfMark(d.mark) ?? DEFAULT_THREAD,
      (d) => markKind(d.mark) === 'thread',
    ),
    { type: 'select', key: '_knurl_pattern', label: 'Pattern',
      showWhen: (d) => markKind(d.mark) === 'knurl',
      valueFrom: (d) => currentKnurl(d).pattern,
      options: KNURL_PATTERN_OPTIONS,
      getMutation: (option, d) => writeKnurlPattern(option, d) },
    { type: 'number', key: '_knurl_pitch', label: 'Pitch', default: DEFAULT_KNURL.pitch,
      showWhen: (d) => markKind(d.mark) === 'knurl', validate: positive, quantity: 'none',
      suggestions: KNURL_PITCHES,
      getMutation: (value, d, context) => writeKnurlPitch(value, d, context) },
    { type: 'checkbox', key: '_knurl_own_name', label: 'Own name', default: false,
      showWhen: (d) => markKind(d.mark) === 'knurl',
      isChecked: (d) => currentKnurl(d).name !== undefined,
      getMutation: (checked, d) => writeKnurlOwnName(checked, d) },
    { type: 'text', key: '_knurl_name', label: 'Name',
      showWhen: (d) => markKind(d.mark) === 'knurl' && currentKnurl(d).name !== undefined,
      placeholder: 'Knurl name',
      getMutation: (value, d) => writeKnurlName(value, d) },
    { type: 'checkbox', key: 'full_length', label: 'Full length', default: true,
      isChecked: (d) => d.full_length !== false,
      getMutation: (checked) => ({ field: 'full_length', value: checked }) },
    { type: 'number', key: 'length', label: 'Length', default: 10,
      showWhen: (d) => d.full_length === false, validate: positive, quantity: 'length' },
    { type: 'checkbox', key: 'reverse', label: 'Reverse', default: false,
      showWhen: (d) => d.full_length === false },
  ],
  proposeOnFirstPick: {
    pickKey: 'faces',
    mutation: (featureId, data, solved) => {
      if (markKind(data.mark) !== 'thread') return null
      const proposed = solvedSurfaceMarkProposal(solved)
      if (proposed === null) return null
      return {
        type: 'set_surface_mark_field', featureId, field: 'mark', value: markWithThread(proposed),
      }
    },
  },
}

/** The translation kind the editor shows: the stored kind, or the legacy
 *  inference for a document without one. The inference is display-only and
 *  never written back by normalize. */
function normalizeTransform(raw: SchemaData): SchemaData {
  return {
    ...raw,
    kind: transformTranslationKindOf(raw),
    _kindInferred: !isTransformTranslationKind(raw.kind),
  }
}

const transformKind = (data: SchemaData) => transformTranslationKindOf(data)
const transformIs = (...kinds: readonly string[]) =>
  (data: SchemaData): boolean => kinds.includes(transformKind(data))

function transformDirectionPick(
  selectionId: string,
  _features?: readonly PartFeature[],
  data?: SchemaData,
): string | null {
  return data !== undefined && transformTranslationKindOf(data) === 'directive_length'
    ? directiveLengthPickProblem(selectionId)
    : null
}

/** Editing a ref on an old no-kind pair authors kind target in the same gesture,
 *  so a new point-site pick uses the point picker and clearing one end keeps
 *  the target kind instead of falling back to manual. */
function legacyTargetKindMutations(data: SchemaData, featureId: string): Mutation[] {
  if (data._kindInferred !== true) return []
  return [{ type: 'set_transform_field', featureId, field: 'kind', value: 'target' }]
}

export const TRANSFORM_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_transform',
  subKey: 'transform',
  normalize: normalizeTransform,
  defaults: {
    bodies: [], operation: 'new', kind: 'manual', translation: [0, 0, 0],
    rotation_angle: 0, scale: 1,
  },
  fields: [
    // Plural, and deliberately without a `transform:` coercion, for the same
    // reason DELETE_BODY_SCHEMA's field has none: `@ex1` here means every body
    // that feature made, split siblings included, and `resolvePartPickRef`
    // would narrow it to the first sibling.
    { type: 'pick', key: 'bodies', label: 'Parts', multi: true, names: 'body',
      addMutationType: 'add_transform_body', addValueKey: 'bodyQuery',
      removeMutationType: 'remove_transform_body',
      emptyText: '(pick parts)' },
    { type: 'select', key: 'operation', label: 'Operation', default: 'new',
      options: [{ value: 'new', label: 'New' }, { value: 'replace', label: 'Replace' }] },
    // Translation kind: the mode keeps the other modes' stored values, so
    // switching back restores what was typed; only the active mode's rows show.
    { type: 'select', key: 'kind', label: 'Translation', default: 'manual',
      options: TRANSFORM_TRANSLATION_KINDS.map((kind) => ({
        value: kind, label: TRANSFORM_TRANSLATION_KIND_LABELS[kind],
      })) },
    { type: 'number', key: 'translation', label: 'X', arrayField: 'translation', arrayIndex: 0, default: 0, quantity: 'length',
      showWhen: transformIs('manual') },
    { type: 'number', key: 'translation', label: 'Y', arrayField: 'translation', arrayIndex: 1, default: 0, quantity: 'length',
      showWhen: transformIs('manual') },
    { type: 'number', key: 'translation', label: 'Z', arrayField: 'translation', arrayIndex: 2, default: 0, quantity: 'length',
      showWhen: transformIs('manual') },
    { type: 'pick', key: 'translation_from', label: 'Reference point', transform: stripSelectionWrapper,
      showWhen: transformIs('target'),
      validatePick: (id, features) => instancePointPickRefusal('reference', id, features, false, TRANSFORM_SITE_WORDING),
      companionMutations: legacyTargetKindMutations,
      emptyText: '(pick reference)' },
    { type: 'pick', key: 'translation_to', label: 'Target point', transform: stripSelectionWrapper,
      showWhen: transformIs('target'),
      validatePick: (id, features) => instancePointPickRefusal('target', id, features, false, TRANSFORM_SITE_WORDING),
      companionMutations: legacyTargetKindMutations,
      emptyText: '(pick target)' },
    { type: 'pick', key: 'direction_query', label: 'Direction', transform: resolveAxisQuery,
      showWhen: transformIs('direction_distance', 'directive_length'),
      validatePick: transformDirectionPick,
      emptyText: '(pick direction)' },
    { type: 'number', key: 'distance', label: 'Distance', default: 20, validate: nonNegative, min: 0, quantity: 'length',
      showWhen: transformIs('direction_distance') },
    { type: 'checkbox', key: 'invert', label: 'Invert', default: false,
      showWhen: transformIs('direction_distance', 'directive_length') },
    { type: 'number', key: 'rotation_angle', label: 'Angle', default: 0, quantity: 'angle' },
    // A face pick counts as an axis too (a cylinder face's own axis, a flat
    // face's normal) and so does a plane (its normal through its origin), so the
    // empty row names edge, face and plane, like the circular pattern's axis row.
    { type: 'pick', key: 'rotation_axis', label: 'Axis', transform: stripSelectionWrapper,
      emptyText: '(pick axis)' },
    // The Euler triple is a second rotation spelling, shown beside the axis
    // fields: the kernel refuses the pair, and the editor has no control that
    // writes the null clear a mode toggle would need.
    { type: 'number', key: 'rotation_euler', label: 'Euler X', arrayField: 'rotation_euler', arrayIndex: 0, default: 0, quantity: 'angle' },
    { type: 'number', key: 'rotation_euler', label: 'Euler Y', arrayField: 'rotation_euler', arrayIndex: 1, default: 0, quantity: 'angle' },
    { type: 'number', key: 'rotation_euler', label: 'Euler Z', arrayField: 'rotation_euler', arrayIndex: 2, default: 0, quantity: 'angle' },
    { type: 'number', key: 'scale', label: 'Factor', default: 1, quantity: 'none' },
    { type: 'pick', key: 'scale_center_from', label: 'Origin', transform: stripSelectionWrapper,
      emptyText: '(pick origin)' },
  ],
}

export const MIRROR_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_mirror',
  subKey: 'mirror',
  defaults: {
    subject: 'body', body: '', source_features: [], plane: '', keep_original: true, merge: true,
  },
  fields: [
    // The pattern's subject switch, read with absence meaning body (every
    // document written before the feature subject existed is a body mirror).
    { type: 'select', key: 'subject', label: 'Subject', default: 'body', presentation: 'tabs',
      options: [{ value: 'body', label: 'Part' }, { value: 'feature', label: 'Feature' }] },
    { type: 'pick', key: 'body', label: 'Part', names: 'body', showWhen: (d) => d.subject !== 'feature',
      emptyText: '(pick part)' },
    // The mirrored features are feature rows; each source's own add or cut is
    // reapplied reflected inside the part it shaped, in feature-log order. A
    // viewport face or edge click maps to the feature that made it. The chip's
    // order is presentation only.
    { type: 'pick', key: 'source_features', label: 'Source Features', multi: true, names: 'feature',
      addMutationType: 'add_mirror_source', addValueKey: 'sourceFeature',
      removeMutationType: 'remove_mirror_source',
      validatePick: toolSourcePickRefusal('mirror'),
      showWhen: (d) => d.subject === 'feature',
      emptyText: '(pick sources)' },
    { type: 'pick', key: 'target_body', label: 'Target part', transform: resolvePartPickRef, names: 'body',
      showWhen: (d) => d.subject === 'feature', emptyText: '(pick target part)' },
    { type: 'pick', key: 'plane', label: 'Mirror Plane', transform: stripSelectionWrapper,
      validatePick: planePickRefusal,
      emptyText: '(pick plane)' },
    // The source's own operation is reapplied in the same body, so these two
    // whole-body modes have no meaning on a feature mirror (the drive and the
    // kernel refuse them by name). The editor hides them.
    { type: 'checkbox', key: 'keep_original', label: 'Keep Original', default: true,
      showWhen: (d) => d.subject !== 'feature' },
    { type: 'checkbox', key: 'merge', label: 'Merge', default: true,
      showWhen: (d) => d.subject !== 'feature' },
  ],
}

export const SPLIT_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_split',
  subKey: 'split',
  defaults: { bodies: [], plane: '', keep: 'both' },
  fields: [
    // Plural, and without a `transform:` coercion for the same reason
    // TRANSFORM_SCHEMA's field has none: `@ex1` here means every body that
    // feature made, split siblings included.
    { type: 'pick', key: 'bodies', label: 'Parts', multi: true, names: 'body',
      addMutationType: 'add_split_body', addValueKey: 'bodyQuery',
      removeMutationType: 'remove_split_body',
      emptyText: '(pick parts)' },
    { type: 'pick', key: 'plane', label: 'Split Plane', transform: stripSelectionWrapper,
      validatePick: planePickRefusal,
      emptyText: '(pick plane)' },
    { type: 'select', key: 'keep', label: 'Keep', default: 'both',
      options: [
        { value: 'above', label: 'Above' },
        { value: 'below', label: 'Below' },
        { value: 'both', label: 'Both' },
      ] },
  ],
}

/**
 * The pattern and mirror source chip's own rule: a source is a feature row,
 * picked from the tree or through a viewport face or edge the feature made
 * (the pick hook maps the primitive to its creator before this rule sees it).
 * Only an earlier feature the kernel's tool table can hand a tool back for
 * produces something the repeat can reapply (the order and self-reference rule
 * is the pick hook's, shared with every other feature-reference field). Both
 * read the one shared kind list (kernel/features/patternSourceKinds.ts), so
 * admitting a kind is one edit.
 */
function toolSourcePickRefusal(noun: 'mirror' | 'pattern') {
  const sourceSentence = noun === 'mirror'
    ? `a mirror source is ${PATTERN_SOURCE_KIND_LIST}`
    : `a feature pattern repeats ${PATTERN_SOURCE_KIND_LIST}`
  return (
    id: string,
    features?: readonly PartFeature[],
    _data?: unknown,
    _featureId?: string,
    options?: { origin?: 'face' | 'edge' },
  ): string | null => {
    if (!id.startsWith('@') || id.includes('/')) {
      return 'pick a feature row or a face it made'
    }
    if (features === undefined) return null
    const feature = features.find((candidate) => candidate.id === id.slice(1))
    if (feature === undefined) {
      return `pick a feature row (${PATTERN_SOURCE_KIND_LIST}) in the Features list`
    }
    if (isPatternSourceKind(feature.kind)) return null
    const origin = options?.origin
    if (origin !== undefined) {
      return `that ${origin} was made by ${featureDisplayName(feature, features)}; ${sourceSentence}`
    }
    return sourceSentence
  }
}

// Both pattern kinds repeat the same thing: one feature, two subjects, one
// source list. The rows are one array so the two schemas cannot drift; each
// kind appends only its own instance grid.
export const PATTERN_SOURCE_FIELDS: EditorFieldDef[] = [
  // A part pattern copies a whole part; a feature pattern reapplies earlier
  // solid producers' own add or cut.
  { type: 'select', key: 'subject', label: 'Subject', default: 'body', presentation: 'tabs',
    options: [{ value: 'body', label: 'Part' }, { value: 'feature', label: 'Feature' }] },
  { type: 'pick', key: 'source_body', label: 'Part', transform: resolvePartPickRef, names: 'body',
    showWhen: (d) => d.subject !== 'feature', emptyText: '(pick the part to copy)' },
  // The sources are feature rows picked from the tree or from the geometry
  // they made: every source is reapplied at each grid instance, in the order
  // the sources sit in the feature log; the earliest source's first produced
  // body is the instance-0 seed (the count includes it and the grid leaves it
  // in place). The chip's own order is presentation only, because the kernel
  // sorts by the log.
  { type: 'pick', key: 'source_features', label: 'Source Features', multi: true, names: 'feature',
    addMutationType: 'add_pattern_source', addValueKey: 'sourceFeature',
    removeMutationType: 'remove_pattern_source',
    validatePick: toolSourcePickRefusal('pattern'),
    showWhen: (d) => d.subject === 'feature',
    emptyText: '(pick sources)' },
  { type: 'pick', key: 'target_body', label: 'Target part', transform: resolvePartPickRef, names: 'body',
    showWhen: (d) => d.subject === 'feature', emptyText: '(pick target part)' },
]

/** The pattern operation row; only an instance pattern adds Cut, and its row
 *  is a segmented selector like Extrude's. */
const patternOperationField = (
  options: { value: string; label: string }[],
  presentation?: 'segmented',
): EditorFieldDef => ({
  type: 'select', key: 'operation', label: 'Operation', default: 'add',
  ...(presentation === undefined ? {} : { presentation }),
  showWhen: (d) => d.subject !== 'feature',
  options,
})

const PATTERN_OPERATION_ADD_NEW = patternOperationField([
  { value: 'add', label: 'Add' },
  { value: 'new', label: 'New' },
])

const INSTANCE_PATTERN_OPERATION = patternOperationField([
  { value: 'add', label: 'Add' },
  { value: 'cut', label: 'Cut' },
  { value: 'new', label: 'New' },
], 'segmented')

// A Part-subject Add lands its whole array in another part: the source is
// instance 0 and is consumed into it, so this is the merge target the extrude
// family names the same way (the stored key is shared with the Feature
// subject's "Target part"). "New" mints independent parts and ignores it.
const PATTERN_MERGE_TARGET_FIELD: EditorFieldDef = {
  type: 'pick', key: 'target_body', label: 'Merge target', transform: resolvePartPickRef, names: 'body',
  showWhen: (d) => d.subject !== 'feature' && (d.operation ?? 'add') === 'add',
  removeValue: undefined, emptyText: '(the source part)',
}

// Cut subtracts the placed copies from this part, so it is required on the
// Cut path; the same key as Add's merge target, shown for the other operation.
const INSTANCE_CUT_TARGET_FIELD: EditorFieldDef = {
  type: 'pick', key: 'target_body', label: 'Target part', transform: resolvePartPickRef, names: 'body',
  showWhen: (d) => d.subject !== 'feature' && d.operation === 'cut',
  removeValue: undefined, emptyText: '(pick target part)',
}

/** Show a legacy feature pattern with its inferred subject and the singular
 *  source as the one-element list it means, without rewriting the document. */
function normalizePatternSource(raw: SchemaData): SchemaData {
  const data: SchemaData = { ...raw, subject: patternSubject(raw) }
  if (!Array.isArray(data.source_features)) {
    const legacy = data.source_feature
    data.source_features = typeof legacy === 'string' && legacy !== '' ? [legacy] : []
  }
  return data
}

const patternSkipField = (): TextFieldDef => ({
  // The page-selector text: signed indices only, `i:j` for a grid cell.
  type: 'text', key: 'skip', label: 'Skip Instances', default: '',
  placeholder: 'e.g. 2, 5 or 2:-1',
  title: SKIP_LIST_TITLE,
  format: (v) => formatSkipList(Array.isArray(v) ? v as SkipEntry[] : []),
  parse: (text) => { const parsed = parseSkipList(text); return parsed.ok ? parsed.skip : null },
  parseReason: (text) => { const parsed = parseSkipList(text); return parsed.ok ? null : parsed.error },
})

/** A directive-length pick needs a length of its own. A body pick carries its
 *  kind as the query's type restriction (`:straightedge`, `:cylinderface`, ...),
 *  so a face without one, or a curved edge, is refused here with the reason; a
 *  sketch entity pick carries no restriction and is left to the kernel, which
 *  resolves the line's length and refuses a circle by name. */
const LENGTH_PICK = /:(straightedge|cylinderface|coneface)$/

export function directiveLengthPickProblem(selectionId: string): string | null {
  const reason = 'directive length needs a pick with a length (a straight edge, cylinder or cone)'
  if (LENGTH_PICK.test(selectionId)) return null
  if (selectionId.startsWith('entity:')) return null
  const kind = /:([a-z]+)$/.exec(selectionId)?.[1]
  const noun = kind === 'flatface' ? 'a planar face'
    : kind === 'edge' || kind === 'circle' || kind === 'arc' ? 'a circle'
      : 'that pick'
  return `${reason}; ${noun} has none`
}

const linearDirectionPick = (modeKey: string) =>
  (selectionId: string, _features?: readonly PartFeature[], data?: SchemaData): string | null =>
    data?.[modeKey] === 'directive_length' ? directiveLengthPickProblem(selectionId) : null

/** The resolved spacing a directive-length direction produced, for its read-only
 *  row; null until a solve has reported one. */
const spacingRow = (label: string, key: string, resultKey: string): ReadonlyFieldDef => ({
  type: 'readonly', key, label, quantity: 'length',
  value: (solved) => {
    const pitch = solvedNumber(solved, resultKey)
    return pitch === null ? null : String(Math.round(pitch * 1e6) / 1e6)
  },
})

const MANUAL_ROWS = (prefix: string, modeKey: string, field: string): EditorFieldDef[] => [
  { type: 'number', key: field, label: `${prefix}X`, arrayField: field, arrayIndex: 0, default: 0, quantity: 'length',
    showWhen: (d) => d[modeKey] === 'manual' },
  { type: 'number', key: field, label: `${prefix}Y`, arrayField: field, arrayIndex: 1, default: 0, quantity: 'length',
    showWhen: (d) => d[modeKey] === 'manual' },
  { type: 'number', key: field, label: `${prefix}Z`, arrayField: field, arrayIndex: 2, default: 0, quantity: 'length',
    showWhen: (d) => d[modeKey] === 'manual' },
]

export const LINEAR_PATTERN_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_linear_pattern',
  subKey: 'linear_pattern',
  defaults: { subject: 'body', operation: 'add', count: 2, pitch: 20, source_features: [] },
  normalize: normalizePatternSource,
  fields: [
    ...PATTERN_SOURCE_FIELDS,
    PATTERN_OPERATION_ADD_NEW,
    PATTERN_MERGE_TARGET_FIELD,
    // How this direction gets its step. The mode keeps the other modes' fields
    // in the document, so switching back restores what was typed; only the
    // active mode's rows show.
    { type: 'select', key: 'direction_mode', label: 'Direction type', default: 'direction_distance',
      options: LINEAR_DIRECTION_MODES.map((mode) => ({ value: mode, label: LINEAR_DIRECTION_MODE_LABELS[mode] })) },
    { type: 'pick', key: 'direction_query', label: 'Direction', transform: resolveAxisQuery,
      showWhen: (d) => d.direction_mode !== 'manual',
      validatePick: linearDirectionPick('direction_mode'),
      emptyText: '(pick direction)' },
    { type: 'checkbox', key: 'invert', label: 'Invert', default: false },
    // Count is the total on direction 1 and includes the source's own slot: 2
    // makes one copy. Count 1 keeps only the original and is a quiet no-op,
    // unless a Part-subject `target_body` names a distinct part, where the
    // source alone still fuses into it, so the floor is 1. The schema leaves the
    // floor to validateWith so the shared rule's sentence is what the user sees.
    { type: 'number', key: 'count', label: 'Count', default: 2, parse: 'int',
      max: MAX_ARRAY_COUNT, validateWith: (v) => arrayCountProblem('count', v), quantity: 'count' },
    // Direction + Distance reads a pitch; Directive length reads the pick's own
    // length instead, shown from the last solve; Manual reads the vector below.
    { type: 'number', key: 'pitch', label: 'Pitch', default: 20, validate: nonNegative, min: 0, quantity: 'length',
      showWhen: (d) => d.direction_mode !== 'directive_length' && d.direction_mode !== 'manual' },
    { ...spacingRow('Spacing', 'resolved_pitch', 'resolved_pitch'),
      showWhen: (d) => d.direction_mode === 'directive_length' },
    { type: 'number', key: 'direction', label: 'Step X', arrayField: 'direction', arrayIndex: 0, default: 0, quantity: 'length',
      showWhen: (d) => d.direction_mode === 'manual' },
    { type: 'number', key: 'direction', label: 'Step Y', arrayField: 'direction', arrayIndex: 1, default: 0, quantity: 'length',
      showWhen: (d) => d.direction_mode === 'manual' },
    { type: 'number', key: 'direction', label: 'Step Z', arrayField: 'direction', arrayIndex: 2, default: 0, quantity: 'length',
      showWhen: (d) => d.direction_mode === 'manual' },
    // Centered also generates the reverse side (-1, -2, ...), so count 2 is
    // three instances: the original plus one copy either side.
    { type: 'checkbox', key: 'centered', label: 'Centered', default: false },
    // The retired rectangular mode: direction 2 is the row, direction 1 the
    // column, and the seed cell (0, 0) stays the source.
    { type: 'checkbox', key: 'second_direction', label: '2nd direction', default: false },
    { type: 'select', key: 'direction_2_mode', label: 'Dir 2 type', default: 'direction_distance',
      showWhen: (d) => d.second_direction === true,
      options: LINEAR_DIRECTION_MODES.map((mode) => ({ value: mode, label: LINEAR_DIRECTION_MODE_LABELS[mode] })) },
    { type: 'pick', key: 'direction_2_query', label: 'Direction 2', transform: resolveAxisQuery,
      showWhen: (d) => d.second_direction === true && d.direction_2_mode !== 'manual',
      validatePick: linearDirectionPick('direction_2_mode'),
      emptyText: '(pick direction 2)' },
    { type: 'checkbox', key: 'invert_2', label: 'Invert 2', default: false,
      showWhen: (d) => d.second_direction === true },
    { type: 'number', key: 'count_2', label: 'Count 2', default: 2, quantity: 'count',
      showWhen: (d) => d.second_direction === true, parse: 'int', max: MAX_ARRAY_COUNT,
      validateWith: (v, d) => arrayCountProblem('count_2', v, d.count) },
    { type: 'number', key: 'pitch_2', label: 'Pitch 2', default: 20, quantity: 'length',
      showWhen: (d) => d.second_direction === true
        && d.direction_2_mode !== 'directive_length' && d.direction_2_mode !== 'manual',
      validate: nonNegative, min: 0 },
    { ...spacingRow('Spacing 2', 'resolved_pitch_2', 'resolved_pitch_2'),
      showWhen: (d) => d.second_direction === true && d.direction_2_mode === 'directive_length' },
    ...MANUAL_ROWS('Step 2 ', 'direction_2_mode', 'direction_2').map((f) => ({
      ...f, showWhen: (d: SchemaData) => d.second_direction === true && d.direction_2_mode === 'manual',
    })),
    { type: 'checkbox', key: 'centered_2', label: 'Centered 2', default: false,
      showWhen: (d) => d.second_direction === true },
    patternSkipField(),
  ],
}

export const CIRCULAR_PATTERN_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_circular_pattern',
  subKey: 'circular_pattern',
  defaults: { subject: 'body', operation: 'add', count: 4, angle: 360, equal_spacing: true, source_features: [] },
  normalize: normalizePatternSource,
  fields: [
    ...PATTERN_SOURCE_FIELDS,
    PATTERN_OPERATION_ADD_NEW,
    PATTERN_MERGE_TARGET_FIELD,
    // An axis pick is required; `invert_axis` reverses the sweep. A plane is an
    // axis too: its normal through its origin.
    { type: 'pick', key: 'axis', label: 'Axis', transform: resolveAxisQuery,
      emptyText: '(pick axis)' },
    { type: 'checkbox', key: 'invert_axis', label: 'Invert axis', default: false },
    { type: 'number', key: 'count', label: 'Count', default: 4, parse: 'int',
      max: MAX_ARRAY_COUNT, validateWith: (v) => arrayCountProblem('count', v), quantity: 'count' },
    // Equal spacing (the default) reads the angle as the full sweep: a full turn
    // spreads over 360 / total, a smaller sweep puts the ends ON the sweep ends.
    // Off, the angle is the increment between neighbours.
    { type: 'number', key: 'angle', label: 'Angle', default: 360, quantity: 'angle',
      validate: (v) => v > 0 ? null : 'must be a positive number of degrees; reverse the sense with Invert axis' },
    { type: 'checkbox', key: 'equal_spacing', label: 'Equal spacing', default: true },
    { type: 'checkbox', key: 'centered', label: 'Centered', default: false },
    patternSkipField(),
  ],
}

/** A curve pattern names a plane, flat face or straight edge as the direction
 *  its copies turn about. The kernel owns the exact resolution (a curved face
 *  and a body are named there), so the chip only refuses what is certainly not
 *  a direction. */
const normalRefPickRefusal = (id: string): string | null => {
  if (id.startsWith('?')) return null
  if (id.startsWith('@')) return null
  return 'pick a plane, a flat face or a straight edge'
}

export const CURVE_PATTERN_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_curve_pattern',
  subKey: 'curve_pattern',
  defaults: { subject: 'body', operation: 'add', count: 3, spacing: 'equal', orientation: 'tangent', path: [], source_features: [] },
  normalize: (raw) => ({ ...normalizePatternSource(raw), path: normalizeRefList(raw.path) }),
  fields: [
    ...PATTERN_SOURCE_FIELDS,
    PATTERN_OPERATION_ADD_NEW,
    PATTERN_MERGE_TARGET_FIELD,
    // The path is the sweep's path grammar, picked one curve at a time.
    { type: 'pick', key: 'path', label: 'Path', multi: true,
      addMutationType: 'add_curve_pattern_path', addValueKey: 'pathQuery',
      removeMutationType: 'remove_curve_pattern_path', transform: stripSelectionWrapper,
      emptyText: '(pick path)' },
    { type: 'checkbox', key: 'reverse', label: 'Reverse', default: false },
    { type: 'number', key: 'count', label: 'Count', default: 3, parse: 'int',
      max: MAX_ARRAY_COUNT, validateWith: (v) => arrayCountProblem('count', v), quantity: 'count' },
    // Equal spacing splits the path length: the last instance lands on an open
    // path's end, while a closed path splits by the count. Distance is the arc
    // length between neighbours instead.
    { type: 'select', key: 'spacing', label: 'Spacing', default: 'equal',
      options: [{ value: 'equal', label: 'Equal spacing' }, { value: 'distance', label: 'Distance' }] },
    { type: 'number', key: 'distance', label: 'Distance', default: 20, quantity: 'length',
      showWhen: (d) => d.spacing === 'distance', validate: positive, min: 0 },
    // How a copy turns: with the path (a rotation-minimizing frame, so a path
    // whose curvature changes sign does not flip the copies), only about a
    // picked normal, or not at all.
    { type: 'select', key: 'orientation', label: 'Orientation', default: 'tangent',
      options: [
        { value: 'tangent', label: 'Tangential to curve' },
        { value: 'normal_to', label: 'Normal to' },
        { value: 'fixed', label: 'Fixed' },
      ] },
    { type: 'pick', key: 'normal_ref', label: 'Normal to', transform: stripSelectionWrapper,
      showWhen: (d) => d.orientation === 'normal_to', validatePick: normalRefPickRefusal,
      emptyText: '(pick normal)' },
    // No Centered row: a path has a start, not a middle.
    patternSkipField(),
  ],
}

export const INSTANCE_PATTERN_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_instance_pattern',
  subKey: 'instance_pattern',
  defaults: { subject: 'body', operation: 'add', orientation: 'normal', targets: [], source_features: [] },
  normalize: normalizePatternSource,
  fields: [
    ...PATTERN_SOURCE_FIELDS,
    INSTANCE_PATTERN_OPERATION,
    PATTERN_MERGE_TARGET_FIELD,
    INSTANCE_CUT_TARGET_FIELD,
    // Points, not a target form: what the user clicks is inferred. A body
    // point site, a sketch vertex, a whole sketch row (every non-construction
    // point of it) and the origin mix freely in this one list.
    { type: 'pick', key: 'targets', label: 'Points', multi: true,
      addMutationType: 'add_instance_pattern_target', addValueKey: 'targetQuery',
      removeMutationType: 'remove_instance_pattern_target', transform: stripSelectionWrapper,
      validatePick: (id, features) => instancePointPickRefusal('target', id, features),
      emptyText: '(pick points)' },
    { type: 'pick', key: 'reference', label: 'Reference', transform: stripSelectionWrapper,
      validatePick: (id, features) => instancePointPickRefusal('reference', id, features),
      emptyText: '(origin)' },
    { type: 'select', key: 'orientation', label: 'Orientation', default: 'normal',
      options: [{ value: 'normal', label: 'Normal' }, { value: 'fixed', label: 'Fixed' }] },
    { type: 'checkbox', key: 'reverse_normal', label: 'Flip normal', default: false,
      showWhen: (d) => d.orientation !== 'fixed' },
    // Only a body pattern that mints independent copies can drop the source;
    // the add path fuses into the source and the feature path has none.
    { type: 'checkbox', key: 'delete_original', label: 'Delete original', default: false,
      showWhen: (d) => d.subject !== 'feature' && (d.operation ?? 'add') === 'new' },
    patternSkipField(),
  ],
}

export const DELETE_PART_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_delete_body',
  subKey: 'delete_body',
  defaults: { bodies: [] },
  fields: [
    // Deliberately NO transform, unlike every other body-naming field. Those are
    // singular by contract, so `resolvePartPickRef` coercing a feature ref `@ex1`
    // to the body id `@body_ex1` is right for them. This field is the plural one:
    // `@ex1` here means every body that feature made, split siblings included
    // (kernel/features/deletePart.ts), and that coercion would silently narrow it
    // to the first sibling -- deleting half a severed part and reporting success.
    // A face pick is body-exact already and resolves in the kernel.
    { type: 'pick', key: 'bodies', label: 'Parts', multi: true, names: 'body',
      addMutationType: 'add_delete_body_ref', addValueKey: 'bodyQuery',
      removeMutationType: 'remove_delete_body_ref',
      emptyText: '(pick parts)' },
  ],
}

export const VARIABLE_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_variable',
  subKey: 'variable',
  defaults: { expression: 0 },
  fields: [
    // A variable is ordinary math over the variables defined above it, so it
    // gets the same expression box as every other number: the wheel steps a
    // plain number, an expression shows its value, and a name the editor cannot
    // resolve says so. There is no value rule: a variable may be zero or
    // negative. The stored `unit` is a display hint only, never a quantity.
    { type: 'number', key: 'expression', label: 'Expression', default: 0, quantity: 'none',
      unitHint: (d) => (typeof d.unit === 'string' && d.unit !== '' ? d.unit : undefined) },
  ],
}

// A helix rides a cylinder face, a circular edge, a sketch circle/line or a
// plane (its normal through its origin, with the radius entered). The type
// restriction rides in the selection id (`...:cylinderface`, `:arc`, ...), so a
// flat/cone face and an ellipse are refused at pick time by omission; the solver
// repeats the check because a hand-written doc skips this gate.
function helixPickRefusal(id: string): string | null {
  // Refuse the face/edge kinds a helix cannot sit on by name. The type
  // restriction rides in the ancestry query (`...:coneface`).
  const refusal = 'a helix sits on a cylinder face, a circular edge, a circle, a line or a plane'
  for (const bad of ['flatface', 'coneface', 'sphereface', 'torusface', 'ellipse']) {
    if (id.includes(':' + bad)) return refusal
  }
  // Everything else a pick can name is a candidate: an ancestry query
  // (?...:cylinderface/:circle/:arc/:straightedge), a sketch entity
  // (@sketch/entity), a topo-fallback face (@body/face/N) or an entity ref.
  // A body or wrong-kind face that slips through is refused by the solver.
  if (id.startsWith('?') || id.startsWith('@') || id.startsWith('entity:')) return null
  return refusal
}

const HELIX_USES_PITCH = (d: SchemaData) => d.mode === 'pitch_turns' || d.mode === 'pitch_height'
const HELIX_USES_TURNS = (d: SchemaData) =>
  d.mode === 'pitch_turns' || d.mode === 'turns_height' || d.mode === 'angle_turns'
const HELIX_USES_HEIGHT = (d: SchemaData) =>
  d.mode === 'pitch_height' || d.mode === 'turns_height' || d.mode === 'angle_height'
const HELIX_USES_ANGLE = (d: SchemaData) => d.mode === 'angle_turns' || d.mode === 'angle_height'
const HELIX_FACE_REF = (d: SchemaData) => typeof d.reference === 'string' && d.reference.includes(':cylinderface')

export const HELIX_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_helix',
  subKey: 'helix',
  defaults: {
    reference: '', radius_mode: 'derived', mode: 'pitch_turns',
    pitch: 1, turns: 5, height: 5, helix_angle: 5, offset: 0, start_angle: 0,
    hand: 'right', direction: 'normal',
  },
  fields: [
    { type: 'pick', key: 'reference', label: 'Reference',
      validatePick: helixPickRefusal, emptyText: '(pick reference)' },
    { type: 'select', key: 'radius_mode', label: 'Radius', default: 'derived',
      options: [{ value: 'derived', label: 'From reference' }, { value: 'entered', label: 'Enter' }] },
    { type: 'number', key: 'radius', label: 'Radius', default: 5,
      showWhen: (d) => d.radius_mode === 'entered', validate: positive, quantity: 'length' },
    { type: 'select', key: 'mode', label: 'Define by', default: 'pitch_turns',
      options: [
        { value: 'pitch_turns', label: 'Pitch + Turns' },
        { value: 'pitch_height', label: 'Pitch + Height' },
        { value: 'turns_height', label: 'Turns + Height' },
        { value: 'angle_turns', label: 'Angle + Turns' },
        { value: 'angle_height', label: 'Angle + Height' },
      ] },
    { type: 'number', key: 'pitch', label: 'Pitch', default: 1, showWhen: HELIX_USES_PITCH, validate: positive, quantity: 'length' },
    { type: 'number', key: 'turns', label: 'Turns', default: 5, showWhen: HELIX_USES_TURNS, validate: positive, quantity: 'turns' },
    { type: 'number', key: 'height', label: 'Height', default: 5, showWhen: HELIX_USES_HEIGHT, validate: positive, quantity: 'length' },
    { type: 'number', key: 'helix_angle', label: 'Helix angle', default: 5,
      showWhen: HELIX_USES_ANGLE, validate: between(0, 90), quantity: 'angle' },
    { type: 'checkbox', key: 'height_from_reference', label: 'From reference', default: false,
      showWhen: (d) => HELIX_USES_HEIGHT(d) && HELIX_FACE_REF(d) },
    { type: 'number', key: 'start_angle', label: 'Start angle', default: 0, quantity: 'angle' },
    { type: 'number', key: 'offset', label: 'Offset', default: 0, quantity: 'length' },
    { type: 'select', key: 'hand', label: 'Hand', default: 'right',
      options: [{ value: 'right', label: 'Right' }, { value: 'left', label: 'Left' }] },
    { type: 'select', key: 'direction', label: 'Direction', default: 'normal',
      options: [{ value: 'normal', label: 'Normal' }, { value: 'reverse', label: 'Reverse' }] },
  ],
}

// The deduced readers read the last solve: the transaction writes the
// recognized thickness and the radius each feature used onto its result, so
// the form can show what leaving the field empty would produce without a
// second build.
const deducedNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

export const SHEET_METAL_START_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_sheet_metal_start',
  subKey: 'sheet_metal_start',
  defaults: { fixed_face: '', k_factor: DEFAULT_K_FACTOR },
  fields: [
    { type: 'pick', key: 'fixed_face', label: 'Fixed face',
      transform: stripSelectionWrapper,
      emptyText: '(pick fixed face)' },
    { type: 'number', key: 'thickness', label: 'Thickness', quantity: 'length',
      validate: positive,
      deduced: (solved) => deducedNumber((solved as { thickness?: unknown } | null)?.thickness) },
    { type: 'number', key: 'k_factor', label: 'K-factor', default: DEFAULT_K_FACTOR, quantity: 'none',
      validate: between(0, 1) },
    { type: 'number', key: 'default_radius', label: 'Bend radius', quantity: 'length',
      validate: positive,
      deduced: (solved) => deducedNumber((solved as { bend_radius?: unknown } | null)?.bend_radius) },
    // The view is a top-level document field (`sheet_view`), never a nested
    // param: the kernel ignores it, and the mutation has its own writer so the
    // stored value survives the volatile-key filter.
    { type: 'select', key: 'sheet_view', label: 'View', default: 'folded',
      valueFromFeature: (feature) => (feature.kind === 'sheet_metal_start' ? feature.sheet_view : undefined),
      options: [{ value: 'folded', label: 'Folded' }, { value: 'flat', label: 'Flat' }],
      mutation: (fid, option) => ({ type: 'set_sheet_view', featureId: fid, view: option as SheetView }) },
    // A rip opens a closed loop Convert cannot otherwise unfold; the section
    // also offers the last refusal's suggested targets as chips.
    { type: 'rips', key: 'rips', label: 'Rips' },
  ],
}

export const SHEET_EDGE_FLANGE_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_sheet_edge_flange',
  subKey: 'sheet_edge_flange',
  defaults: { edges: [], length: 10, length_ref: 'outer', angle: 90, direction: 'up' },
  fields: [
    { type: 'pick', key: 'edges', label: 'Edges', multi: true,
      addMutationType: 'add_sheet_edge_flange_edge', addValueKey: 'edgeQuery',
      removeMutationType: 'remove_sheet_edge_flange_edge',
      transform: resolveAxisQuery,
      validatePick: edgeFlangePickRefusal,
      emptyText: '(pick outline edges)' },
    { type: 'number', key: 'length', label: 'Length', default: 10, quantity: 'length', validate: positive },
    { type: 'number', key: 'start_offset', label: 'Start offset', quantity: 'length',
      validate: nonNegative, min: 0, placeholder: '0' },
    { type: 'number', key: 'end_offset', label: 'End offset', quantity: 'length',
      validate: nonNegative, min: 0, placeholder: '0' },
    // The tangent option makes the angle irrelevant; above 90 the outer and
    // inner refs measure to the skin tangent instead of the virtual sharp.
    { type: 'select', key: 'length_ref', label: 'Length from', default: 'outer', presentation: 'tabs',
      options: [
        { value: 'outer', label: 'Outer' },
        { value: 'inner', label: 'Inner' },
        { value: 'tangent', label: 'Tangent' },
      ] },
    { type: 'number', key: 'angle', label: 'Angle', default: 90, quantity: 'angle', validate: between(0, 180) },
    // A value row like extrude's Direction: Up is A inner, Down is A outer
    // (the convention lives in the quick doc). A bare tab strip would carry no
    // label saying what is up or down.
    { type: 'select', key: 'direction', label: 'Direction', default: 'up', presentation: 'segmented',
      options: [{ value: 'up', label: 'Up' }, { value: 'down', label: 'Down' }] },
    { type: 'number', key: 'radius', label: 'Radius', quantity: 'length', validate: positive,
      deduced: (solved) => deducedNumber((solved as { bend_radius?: unknown } | null)?.bend_radius) },
  ],
}

/** A sheet-bend line pick: a straight sketch line. A body edge/face query is
 *  refused at the chip, and a known arc or spline names its kind. */
const sheetBendLinePickRefusal = (
  id: string,
  features?: readonly PartFeature[],
): string | null => {
  if (id.startsWith('?') || id.startsWith('edge:') || id.startsWith('face:') || id.startsWith('body:')) {
    return 'pick a sketch line'
  }
  if (features === undefined) return null
  const sketches = new Map(
    features.filter(feature => feature.kind === 'sketch').map(feature => [feature.id, feature]),
  )
  const picked = parseSketchLocationRef(id, new Set(sketches.keys()))
  if (picked === null || picked.kind === 'sketch') return null
  const sketch = sketches.get(picked.sketchId)
  if (sketch === undefined) return null
  const entities = (sketch.entities ?? []) as { id?: string; kind?: string }[]
  const entity = entities.find(row => row.id === picked.entityId)
  if (entity === undefined) return null
  const kind = String(entity.kind ?? '')
  if (kind === 'line') return null
  return `the bend line must be a straight line, not ${entityKindPhrase(kind) ?? 'that'}`
}

export const SHEET_BEND_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_sheet_bend',
  subKey: 'sheet_bend',
  defaults: { line: '', angle: 90, direction: 'up', fixed_side: 'left', line_position: 'middle' },
  fields: [
    { type: 'pick', key: 'line', label: 'Line', transform: resolveAxisQuery,
      validatePick: sheetBendLinePickRefusal,
      emptyText: '(pick sketch line)' },
    { type: 'number', key: 'angle', label: 'Angle', default: 90, quantity: 'angle', validate: between(0, 180) },
    { type: 'select', key: 'direction', label: 'Direction', default: 'up', presentation: 'segmented',
      options: [{ value: 'up', label: 'Up' }, { value: 'down', label: 'Down' }] },
    { type: 'number', key: 'radius', label: 'Radius', quantity: 'length', validate: positive,
      deduced: (solved) => deducedNumber((solved as { bend_radius?: unknown } | null)?.bend_radius) },
    { type: 'select', key: 'fixed_side', label: 'Fixed side', default: 'left', presentation: 'segmented',
      options: [{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }] },
    { type: 'select', key: 'line_position', label: 'Line is', default: 'middle', presentation: 'segmented',
      options: [
        { value: 'start', label: 'Start' },
        { value: 'middle', label: 'Middle' },
        { value: 'end', label: 'End' },
      ] },
  ],
}

export const SHEET_METAL_END_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_sheet_metal_end',
  subKey: 'sheet_metal_end',
  defaults: { start: '', result: 'bent' },
  fields: [
    // The start row's feature id, with or without the `@` ref prefix. Empty
    // means "the one tracked sheet"; the leaf refuses an ambiguous part.
    { type: 'text', key: 'start', label: 'Sheet start',
      placeholder: 'the only tracked sheet' },
    // Bent keeps the folded B-rep; Flat installs the flat solid as the part's
    // shape. Either way the sheet state is gone after End.
    { type: 'select', key: 'result', label: 'Result', default: 'bent', presentation: 'segmented',
      options: [{ value: 'bent', label: 'Bent' }, { value: 'flat', label: 'Flat' }] },
  ],
}

export const DERIVE_PART_SCHEMA: FeatureEditorSchema = {
  mutationPrefix: 'set_derive_part',
  subKey: 'derive_part',
  defaults: { source: '' },
  fields: [
    { type: 'source', key: 'source', label: 'Source' },
  ],
}

export const EDITOR_SCHEMAS: Record<string, FeatureEditorSchema> = {
  extrude: EXTRUDE_SCHEMA,
  revolve: REVOLVE_SCHEMA,
  sweep: SWEEP_SCHEMA,
  wrap: WRAP_SCHEMA,
  fillet: FILLET_SCHEMA,
  chamfer: CHAMFER_SCHEMA,
  shell: SHELL_SCHEMA,
  move_face: MOVE_FACE_SCHEMA,
  delete_face: DELETE_FACE_SCHEMA,
  boolean: BOOLEAN_SCHEMA,
  hole: HOLE_SCHEMA,
  surface_mark: SURFACE_MARK_SCHEMA,
  transform: TRANSFORM_SCHEMA,
  mirror: MIRROR_SCHEMA,
  split: SPLIT_SCHEMA,
  linear_pattern: LINEAR_PATTERN_SCHEMA,
  circular_pattern: CIRCULAR_PATTERN_SCHEMA,
  curve_pattern: CURVE_PATTERN_SCHEMA,
  instance_pattern: INSTANCE_PATTERN_SCHEMA,
  derive_part: DERIVE_PART_SCHEMA,
  delete_body: DELETE_PART_SCHEMA,
  variable: VARIABLE_SCHEMA,
  helix: HELIX_SCHEMA,
  sheet_metal_start: SHEET_METAL_START_SCHEMA,
  sheet_edge_flange: SHEET_EDGE_FLANGE_SCHEMA,
  sheet_bend: SHEET_BEND_SCHEMA,
  sheet_metal_end: SHEET_METAL_END_SCHEMA,
}

/** The normalized schema data a feature editor reads for a feature: its kind's
 *  sub-dict with defaults and normalize applied. The arming rule and the
 *  edit-reference reader share this one reader. */
export function featureSchemaData(feature: { kind: string }): SchemaData {
  const schema = EDITOR_SCHEMAS[feature.kind]
  if (!schema) return {}
  const raw = schemaBagOf(feature)[schema.subKey] ?? schema.defaults
  return schema.normalize ? schema.normalize(raw) : raw
}
