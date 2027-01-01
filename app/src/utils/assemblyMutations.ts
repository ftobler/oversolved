// Pure mutations over an AssemblyDoc. Viewport-free and unit-testable: given a
// doc they return a new doc, never mutating the input. The AssemblyEditor wires
// these to executeCommand handlers and to the tree's per-instance controls.

import type {
  AssemblyDoc, AssemblyFeature, MateFeature, MateFeatureDef, MateKind, MateRef, MateRefField,
  PartInstance, Transform3D,
} from '@/types/cad'
import { randomId } from '@/utils/yamlMutations/helpers'
import { EMPTY_MATE_REF, MATE_KIND_LABELS } from '@/utils/mateKinds'
import { ASSEMBLY_HANDLE, ASSEMBLY_ORIGIN_ID } from '@/utils/assemblyBuiltins'
import { IDENTITY_TRANSFORM, quatFromEulerXyz, quatToEulerXyz } from '@/utils/transform3d'

export { IDENTITY_TRANSFORM }

/** Feature ids are randomId(18) everywhere in this project (code_guideline.md §5). */
export function mintFeatureId(): string {
  return randomId(18)
}

// The seed content of a freshly created assembly document. `kind` is what
// WorkspacePage routes on, and an empty `features` is what makes useAssemblyDoc
// prepend ASSEMBLY_BUILTIN_DEFAULTS on load. Deliberately does NOT bake the
// built-ins in: two places minting the assembly origin could drift apart, and
// the loader is already the one source of truth for them.
export function emptyAssemblyDoc(): AssemblyDoc {
  return { kind: 'assembly', features: [] }
}

// Deep structural equality that treats object key order as insignificant. The
// point is the cleared-label no-op: a later re-add can insert a key at a
// different position than the original literal, which `JSON.stringify` reads as
// a change. Arrays stay order-significant (a reorder IS a change).
//
// Keys whose value is `undefined` are ignored on both sides. The document is
// serialized to YAML, where absent and undefined are the same document, and a
// mutation that materializes `{ fixed: undefined }` over an instance that never
// had the key must not read as a change.
function definedKeys(o: object): string[] {
  const rec = o as Record<string, unknown>
  return Object.keys(rec).filter(k => rec[k] !== undefined)
}

function deepEquals(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!deepEquals(a[i], b[i])) return false
    }
    return true
  }
  const ak = definedKeys(a)
  const bk = definedKeys(b)
  if (ak.length !== bk.length) return false
  const ar = a as Record<string, unknown>
  const br = b as Record<string, unknown>
  for (const key of ak) {
    if (!(key in br)) return false
    if (!deepEquals(ar[key], br[key])) return false
  }
  return true
}

// Everything but `features`. Setting the key to `undefined` drops it from the
// comparison, which lets the compare stay key-set based whether or not a side
// carried the key at all.
function withoutFeatures(doc: AssemblyDoc): Record<string, unknown> {
  return { ...(doc as unknown as Record<string, unknown>), features: undefined }
}

// Whole-doc equality for the undo funnel's no-op guard. Every assembly mutation
// is pure but mints a fresh doc even for a value no-op (setInstanceVisible with
// the already-current value), so the funnel's reference fast path alone misses
// that class.
//
// The compare is a touched slice, not a whole-document stringify: a mutation
// reuses every untouched feature object by reference, so only the positional
// entries that differ by reference can describe a change. That turns the
// keystroke path inside a coalescing mate or instance edit from O(doc) into
// O(changed feature). The untouched-feature reference walk is what makes it
// sound; the funnel keeps `next === current` in front of this so a real edit
// never even reaches it.
//
// Unlike the part editor's sliced `noOpSliceFor`, which narrows the compare to
// the touched feature to avoid an O(doc) walk on a large feature list, this
// compares by feature reference and falls back to a whole-doc deepEquals only
// when the shape changed. Assemblies are small and hold no inline payloads
// (instances are references, not embedded data), so that fallback is affordable
// and the reference walk is what does the work.
export function assemblyDocEquals(a: AssemblyDoc, b: AssemblyDoc): boolean {
  if (a === b) return true
  const aList = a.features
  const bList = b.features
  if (aList === undefined || bList === undefined) return deepEquals(a, b)
  // A length change is an add or a remove, which a positional walk cannot
  // express, so fall back to the whole-doc compare. The same goes for the rest
  // of the document (kind, part_style), which no assembly mutation touches but
  // which must never be silently dropped if one ever does.
  if (aList.length !== bList.length) return deepEquals(a, b)
  if (!deepEquals(withoutFeatures(a), withoutFeatures(b))) return false
  for (let i = 0; i < aList.length; i++) {
    if (aList[i] === bList[i]) continue
    if (!deepEquals(aList[i], bList[i])) return false
  }
  return true
}

function features(doc: AssemblyDoc): AssemblyFeature[] {
  return doc.features ?? []
}

function existingHandles(doc: AssemblyDoc): Set<string> {
  const handles = new Set<string>()
  for (const f of features(doc)) {
    if (f.kind === 'part_instance' && f.instance) handles.add(f.instance.handle)
  }
  return handles
}

// Mint an assembly-local handle (randomId(8)) that no current instance uses.
// `minted` holds the handles a batch has already given out but not yet placed.
export function mintInstanceHandle(doc: AssemblyDoc, minted?: ReadonlySet<string>): string {
  const taken = existingHandles(doc)
  let handle = randomId(8)
  while (taken.has(handle) || minted?.has(handle)) handle = randomId(8)
  return handle
}

/**
 * Explicit identity and placement for a new instance. An insert in the
 * editor passes only the handle and keeps the identity drop; the drive passes
 * all four so one script step is one deterministic undo entry (D10).
 */
export interface AppendInstanceOptions {
  handle?: string
  featureId?: string
  transform?: Transform3D
  fixed?: boolean
  partId?: string
}

// Append a part instance for the picked part at its current rev. The instance
// drops at the assembly origin with an identity transform unless the caller
// authors a pose.
export function appendPartInstance(
  doc: AssemblyDoc,
  docId: string,
  docRev: number,
  options: AppendInstanceOptions = {},
): AssemblyDoc {
  const instance: PartInstance = {
    handle: options.handle ?? mintInstanceHandle(doc),
    doc_id: docId,
    doc_rev: docRev,
    transform: options.transform ? { ...options.transform } : { ...IDENTITY_TRANSFORM },
    visible: true,
  }
  if (options.partId !== undefined) instance.part_id = options.partId
  if (options.fixed !== undefined) instance.fixed = options.fixed
  const feature: AssemblyFeature = {
    id: options.featureId ?? mintFeatureId(),
    kind: 'part_instance',
    instance,
  }
  return { ...doc, features: [...features(doc), feature] }
}

// Copy an existing instance: same part at the same revision, landing on the
// original's pose so the copy appears exactly on top of it, which is where CAD
// users expect to find it before dragging or mating it into place.
//
// Two things deliberately do NOT ride along. `fixed` is a claim about one part
// anchoring the assembly, so a second fixed copy at the same pose would
// over-constrain the solve. Mates are relationships between parts rather than
// properties of one, so they stay pointed at the original.
export function duplicateInstance(
  doc: AssemblyDoc,
  handle: string,
  options: { handle?: string; featureId?: string } = {},
): AssemblyDoc {
  const source = features(doc).find(
    f => f.kind === 'part_instance' && f.instance?.handle === handle,
  )?.instance
  if (!source) return doc
  const instance: PartInstance = {
    handle: options.handle ?? mintInstanceHandle(doc),
    doc_id: source.doc_id,
    doc_rev: source.doc_rev,
    transform: { ...source.transform },
    visible: source.visible ?? true,
  }
  if (source.part_id !== undefined) instance.part_id = source.part_id
  const feature: AssemblyFeature = {
    id: options.featureId ?? mintFeatureId(),
    kind: 'part_instance',
    instance,
  }
  return { ...doc, features: [...features(doc), feature] }
}

// Drop the part_instance feature (and, by construction, its instance) whose
// instance handle matches. Mates referencing it are left untouched here; a
// dangling mate ref surfaces as stale at solve time (fail-safe over fail-wrong).
export function removeInstance(doc: AssemblyDoc, handle: string): AssemblyDoc {
  return {
    ...doc,
    features: features(doc).filter(
      f => !(f.kind === 'part_instance' && f.instance?.handle === handle),
    ),
  }
}

function updateInstance(
  doc: AssemblyDoc,
  handle: string,
  patch: (inst: PartInstance) => PartInstance,
): AssemblyDoc {
  return {
    ...doc,
    features: features(doc).map(f => {
      if (f.kind !== 'part_instance' || f.instance?.handle !== handle) return f
      return { ...f, instance: patch(f.instance) }
    }),
  }
}

export function setInstanceVisible(doc: AssemblyDoc, handle: string, visible: boolean): AssemblyDoc {
  return updateInstance(doc, handle, inst => ({ ...inst, visible }))
}

export function setInstanceFixed(doc: AssemblyDoc, handle: string, fixed: boolean): AssemblyDoc {
  return updateInstance(doc, handle, inst => ({ ...inst, fixed }))
}

// Toggle a part's instance-level `fixed` flag while keeping the doc's seeds in
// step with what is on screen.
//
// The seed transforms in the doc go stale between solves: only the dragged
// part's seed is written back, so every other part is displayed at its solved
// pose while its seed still holds an old value. Left alone, the next solve would
// restart the mate solver from those stale seeds and relax the whole assembly
// off its current configuration.
//
// So we bake the current solved pose of every instance the solve moved into its
// seed (`transforms`, keyed by handle; `moved` names the handles the solver
// actually changed) and set the toggled part's flag. The solve that follows the
// toggle measures the new freedom; it starts from the exact current, already
// mate-satisfying configuration and holds it. An absent `moved` means no report
// reached this call: every pose is written, the pre-report behaviour.
export function setInstanceFixedFromSolved(
  doc: AssemblyDoc,
  handle: string,
  fixed: boolean,
  transforms: Record<string, Transform3D>,
  moved?: ReadonlySet<string>,
): AssemblyDoc {
  return {
    ...doc,
    features: features(doc).map(f => {
      if (f.kind !== 'part_instance' || !f.instance) return f
      const inst = f.instance
      // A `fixed` instance's seed is authored truth, same rule as
      // bakeSolvedTransforms below: baking solver output over it persists
      // stale solver error into the document. The instance being toggled is
      // the exception -- freezing its current pose is what this call is for.
      if (inst.fixed && inst.handle !== handle) return f
      const solved = transforms[inst.handle]
      // Only a pose the solve reported as moved is written. The solver's own
      // rung (mate-solver/src/tolerance.rs) already absorbed the re-solve
      // noise, so this is a set membership test, not a float comparison.
      const didMove = solved !== undefined && (moved === undefined || moved.has(inst.handle))
      const isTarget = inst.handle === handle
      // An absent `fixed` means false: re-setting false is a no-op, not a
      // change. Treating it as one charged a dead undo entry and materialized a
      // `fixed: false` key over an instance that never had one.
      const flagChanged = isTarget && (inst.fixed ?? false) !== fixed
      // Nothing to write: keep the existing feature object by reference, so a
      // toggle that touches one instance cannot churn the identity of the rest.
      if (!didMove && !flagChanged) return f
      const instance: PartInstance = {
        ...inst,
        transform: didMove ? { ...solved } : inst.transform,
      }
      const nextFixed = flagChanged ? fixed : inst.fixed
      if (nextFixed === undefined) delete instance.fixed
      else instance.fixed = nextFixed
      return { ...f, instance }
    }),
  }
}

// Freeze the instances the solve moved into their seeds, mirroring what
// setInstanceFixedFromSolved bakes but without touching any `fixed` flag.
//
// The doc's seeds go stale between solves: only a dragged part's seed is written
// back on pointer-up, so every other part is drawn at its solved pose while its
// seed still holds the placement pose. A re-solve after a structural edit (a mate
// deleted) restarts the mate solver from those stale seeds, which relaxes the
// whole assembly off the configuration on screen -- a part positioned only by the
// removed mate snaps back to its drop pose and looks like it vanished. Baking
// first makes the next solve start from the current, already mate-satisfying
// poses and only relax the freed DOF. A part with no solved pose (never solved)
// keeps its own seed rather than losing it.
//
// `moved` is the solver's per-part report: only those handles are written, so a
// re-solve that agreed with a seed cannot re-spell it in the document. An
// absent set means no report was available and every part is written, which is
// the pre-report behaviour.
export function bakeSolvedTransforms(
  doc: AssemblyDoc,
  transforms: Record<string, Transform3D>,
  moved?: ReadonlySet<string>,
): AssemblyDoc {
  return {
    ...doc,
    features: features(doc).map(f => {
      if (f.kind !== 'part_instance' || !f.instance) return f
      // A `fixed` instance's seed IS the authored truth: baking a solved pose
      // over it can only ever write solver error back into the document, and
      // every bake compounds the last one. solveAssembly already echoes a
      // fixed part's seed verbatim, so this is belt-and-braces -- but it is
      // the write that would make any leak permanent.
      if (f.instance.fixed) return f
      const solved = transforms[f.instance.handle]
      if (!solved) return f
      if (moved !== undefined && !moved.has(f.instance.handle)) return f
      return { ...f, instance: { ...f.instance, transform: { ...solved } } }
    }),
  }
}

// The origin is drawn from the static anchors whether or not a feature row
// exists, so a flag write there would be a lie. Name the refusal so a headless
// caller gets an answer instead of a silently ignored field.
export class AssemblyOriginAlwaysVisibleError extends Error {
  constructor() {
    super('The assembly origin is always shown')
    this.name = 'AssemblyOriginAlwaysVisibleError'
  }
}

// Show or hide one of the assembly's own planes, keyed by feature id. Planes are
// reference geometry and hidden by default, so this is what a tree eye writes.
// The origin is the exception: it has no eye and refuses a write by name.
export function setBuiltinVisible(doc: AssemblyDoc, id: string, visible: boolean): AssemblyDoc {
  if (id === ASSEMBLY_ORIGIN_ID) throw new AssemblyOriginAlwaysVisibleError()
  return {
    ...doc,
    features: features(doc).map(f => (
      f.id === id && f.kind === 'plane' ? { ...f, visible } : f
    )),
  }
}

// Write a manipulated seed transform. An instance carrying the `fixed` flag
// (the per-instance flag, not the fixed mate) is the assembly's static
// reference frame: it is pinned here rather than only in the UI, so no
// manipulation path can move it even by mistake.
export function setInstanceTransform(
  doc: AssemblyDoc,
  handle: string,
  transform: Transform3D,
): AssemblyDoc {
  return updateInstance(doc, handle, inst => (
    inst.fixed ? inst : { ...inst, transform: { ...transform } }
  ))
}

// Write the instance's translation from a numeric edit in the inline editor.
// Unlike setInstanceTransform this ignores `fixed`: a manual position edit is an
// explicit reseat, not a solver manipulation, so the `fixed` pin must not veto
// it. Orientation is left to setInstanceRotation.
export function setInstancePosition(
  doc: AssemblyDoc,
  handle: string,
  pos: { tx: number; ty: number; tz: number },
): AssemblyDoc {
  return updateInstance(doc, handle, inst => ({
    ...inst,
    transform: { ...inst.transform, tx: pos.tx, ty: pos.ty, tz: pos.tz },
  }))
}

/** Authoring unit for instance orientation: degrees, like the mate editor's angle. */
export interface EulerDeg {
  rx: number
  ry: number
  rz: number
}

/** The angle increment Align snaps each rotation axis to. */
export const ALIGN_STEP_DEG = 45

/** Round an angle in degrees to the nearest multiple of 45, ties toward +Infinity. */
export function snapAlignDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0
  let snapped = Math.round(deg / ALIGN_STEP_DEG) * ALIGN_STEP_DEG
  // A half turn has one canonical spelling, and -0 must read as 0 so a second
  // Align of the same pose is a value no-op.
  if (snapped === -180) snapped = 180
  if (snapped === 0) snapped = 0
  return snapped
}

/** The extrinsic XYZ degree triple of a transform, each axis snapped to 45 degrees. */
export function snappedAlignRotation(transform: Transform3D): EulerDeg {
  const euler = rotationFromTransform(transform)
  return {
    rx: snapAlignDeg(euler.rx),
    ry: snapAlignDeg(euler.ry),
    rz: snapAlignDeg(euler.rz),
  }
}

// The Euler-degrees-to-quaternion conversion shared by the numeric rotation
// field and Align, so the two cannot drift on convention.
function quatFromEulerDeg(euler: EulerDeg): [number, number, number, number] {
  return quatFromEulerXyz([
    (euler.rx * Math.PI) / 180,
    (euler.ry * Math.PI) / 180,
    (euler.rz * Math.PI) / 180,
  ])
}

// The orientation half of the numeric reseat. Like setInstanceAligned this is
// one of the explicit reseats that can re-aim a fixed part: the triad gizmo is
// refused for a `fixed` instance (isManipulable, partManipulation.ts), so
// without these a part fixed at the wrong angle could never be re-aimed -- and
// everything mates onto that frame. Ignores the `fixed` veto for the same
// reason setInstancePosition does.
export function setInstanceRotation(doc: AssemblyDoc, handle: string, euler: EulerDeg): AssemblyDoc {
  const [qx, qy, qz, qw] = quatFromEulerDeg(euler)
  return updateInstance(doc, handle, inst => ({
    ...inst,
    transform: { ...inst.transform, qx, qy, qz, qw },
  }))
}

// Snap the instance orientation to the given exact 45-degree triple and move
// its origin to the assembly origin. Like the numeric position and rotation
// fields this is an explicit manual reseat, so `fixed` does not veto it.
export function setInstanceAligned(doc: AssemblyDoc, handle: string, euler: EulerDeg): AssemblyDoc {
  const [qx, qy, qz, qw] = quatFromEulerDeg(euler)
  return updateInstance(doc, handle, inst => ({
    ...inst,
    transform: { ...inst.transform, tx: 0, ty: 0, tz: 0, qx, qy, qz, qw },
  }))
}

// Point an instance at a different part document. The handle, pose, visibility
// and fixed flag describe the PLACEMENT, not the part, so they stay; `doc_rev`
// was the old part's placement provenance and says nothing about the new one,
// so it resets. Mates name the instance by handle, so their ref rows are left
// untouched: the solve re-resolves each anchor against the new part and reports
// a mate stale when it cannot (fail-safe over fail-wrong).
export function setInstancePartDoc(
  doc: AssemblyDoc,
  handle: string,
  docId: string,
  partId?: string,
): AssemblyDoc {
  return updateInstance(doc, handle, inst => {
    const next: PartInstance = { ...inst, doc_id: docId, doc_rev: 0 }
    // Absent clears the reference, matching the reducer.
    if (partId !== undefined) next.part_id = partId
    else delete next.part_id
    return next
  })
}

/** A transform's orientation as the editor's degree triple. */
export function rotationFromTransform(t: Transform3D): EulerDeg {
  const [rx, ry, rz] = quatToEulerXyz([t.qx, t.qy, t.qz, t.qw])
  return { rx: (rx * 180) / Math.PI, ry: (ry * 180) / Math.PI, rz: (rz * 180) / Math.PI }
}

/** The instance's orientation as the editor's degree triple. */
export function instanceRotation(inst: PartInstance): EulerDeg {
  return rotationFromTransform(inst.transform)
}

// Restore a whole instance to a prior snapshot. The inline editor's Cancel path
// reverts the live edits it applied (position, `fixed` flag) in one write.
export function replaceInstance(doc: AssemblyDoc, handle: string, inst: PartInstance): AssemblyDoc {
  return updateInstance(doc, handle, () => ({ ...inst }))
}

/**
 * The part instances of an assembly, in document order. The counterpart of
 * `mateFeatures`, and the one extraction: the page and the doc hook each kept
 * their own copy of this filter+map, and the page's store-sync effect named the
 * hook's memo in its dependency array while calling its own copy in the body.
 * Two spellings of one rule, with nothing holding them in step.
 */
export function partInstances(doc: AssemblyDoc | null): PartInstance[] {
  if (!doc) return []
  return features(doc)
    .filter((f): f is AssemblyFeature & { instance: PartInstance } => f.kind === 'part_instance' && !!f.instance)
    .map(f => f.instance)
}

export function findInstance(doc: AssemblyDoc, handle: string): PartInstance | undefined {
  for (const f of features(doc)) {
    if (f.kind === 'part_instance' && f.instance?.handle === handle) return f.instance
  }
  return undefined
}

// ─── Mate features (Stage 8) ───

/** The mates of an assembly, paired with the feature id the solve status keys its marks by. */
export function mateFeatures(doc: AssemblyDoc): MateFeature[] {
  return features(doc)
    .filter((f): f is AssemblyFeature & { mate: MateFeatureDef } => f.kind === 'mate' && !!f.mate)
    .map(f => ({ id: f.id, mate: f.mate }))
}

export function findMate(doc: AssemblyDoc, featureId: string): MateFeatureDef | undefined {
  for (const f of features(doc)) {
    if (f.kind === 'mate' && f.id === featureId) return f.mate
  }
  return undefined
}

/**
 * The default display name for a newly created mate: the kind's label and the
 * lowest one-based ordinal its same-kind siblings do not already use.
 *
 * Minting it at creation (appendMate) rather than deriving it at render is what
 * keeps the name stable: a render ordinal renumbers every later mate when an
 * earlier one of the same kind is deleted, so an unlabelled "Fixed 2" silently
 * became "Fixed 1". A legacy doc whose mates predate this stored its label
 * nowhere, so it keeps the kind label alone until first renamed; `setMateLabel`
 * re-mints a stable default on the first clear.
 *
 * The free-ordinal walk, not a count, is what makes a clear collision-free: with
 * `m1=Fixed 1` and `m2=Fixed 2`, clearing `m1` must take "Fixed 1" (its own
 * slot), not "Fixed 3" and never a duplicate of `m2`. `exceptId` excludes the
 * mate being renamed from the used set; only labels shaped `<kind label> <n>`
 * reserve an ordinal, so a custom name reserves nothing.
 */
export function defaultMateName(doc: AssemblyDoc, kind: MateKind, exceptId?: string): string {
  const label = MATE_KIND_LABELS[kind] ?? kind
  const prefix = `${label} `
  const used = new Set<number>()
  for (const f of features(doc)) {
    if (f.kind !== 'mate' || f.id === exceptId || f.mate?.kind !== kind) continue
    const stored = f.mate.label
    if (stored !== undefined && stored.startsWith(prefix)) {
      const suffix = stored.slice(prefix.length)
      if (/^\d+$/.test(suffix)) used.add(Number(suffix))
    }
  }
  let ordinal = 1
  while (used.has(ordinal)) ordinal++
  return `${label} ${ordinal}`
}

/**
 * The explicit half of a new mate: a label, both refs and the parameter patch.
 * The UI passes none of it (a mate is authored before it is aimed); a drive
 * step passes the whole mate so one step is one undo entry (D9).
 */
export interface AppendMateOptions {
  label?: string
  ref_a?: MateRef
  ref_b?: MateRef
  patch?: MateParamPatch
}

/**
 * Append a mate. A bare call carries both references empty: the user inserts the
 * kind, then picks `ref_a` and `ref_b`. Until both resolve, the solve reports it
 * stale and it renders red, the same signal a mate whose geometry was deleted
 * gives.
 *
 * The caller mints `id` so it can select and arm the new mate in the same event.
 * The default label is minted and STORED here, so the tree never has to derive a
 * name from render position.
 */
export function appendMate(
  doc: AssemblyDoc,
  kind: MateKind,
  id: string,
  options: AppendMateOptions = {},
): AssemblyDoc {
  const base: MateFeatureDef = {
    kind,
    label: options.label ?? defaultMateName(doc, kind),
    ref_a: options.ref_a ? { ...options.ref_a } : { ...EMPTY_MATE_REF },
    ref_b: options.ref_b ? { ...options.ref_b } : { ...EMPTY_MATE_REF },
  }
  const feature: AssemblyFeature = {
    id,
    kind: 'mate',
    mate: options.patch ? applyMatePatch(base, options.patch) : base,
  }
  return { ...doc, features: [...features(doc), feature] }
}

/** One pasted instance: the page mints the handle and feature id. */
export interface PastedInstance {
  docId: string
  docRev: number
  partId?: string
  handle?: string
  featureId?: string
  transform?: Transform3D
  fixed?: boolean
}

/**
 * The TypeScript twin of the Rust `paste_parts` reducer: append the instances,
 * then the mates. A handle or id the document already holds throws, and so does
 * a mate ref that names neither an instance now in the document nor the
 * assembly frame, so the oracle refuses where the engine refuses. An unlabelled
 * mate takes the next free default name, minted against the mates appended
 * before it.
 */
export function pasteParts(
  doc: AssemblyDoc,
  parts: readonly PastedInstance[],
  mates: readonly MateFeature[],
): AssemblyDoc {
  let next = doc
  for (const part of parts) {
    if (part.handle !== undefined && existingHandles(next).has(part.handle)) {
      throw new Error(`The pasted part handle ${part.handle} is already in the assembly`)
    }
    if (part.featureId !== undefined && features(next).some(f => f.id === part.featureId)) {
      throw new Error(`The pasted feature id ${part.featureId} is already in the assembly`)
    }
    next = appendPartInstance(next, part.docId, part.docRev, {
      ...(part.partId !== undefined && { partId: part.partId }),
      ...(part.handle !== undefined && { handle: part.handle }),
      ...(part.featureId !== undefined && { featureId: part.featureId }),
      ...(part.transform !== undefined && { transform: part.transform }),
      ...(part.fixed !== undefined && { fixed: part.fixed }),
    })
  }
  for (const pasted of mates) {
    if (features(next).some(f => f.id === pasted.id)) {
      throw new Error(`The pasted mate id ${pasted.id} is already in the assembly`)
    }
    const handles = existingHandles(next)
    for (const ref of [pasted.mate.ref_a, pasted.mate.ref_b]) {
      if (ref.part !== ASSEMBLY_HANDLE && !handles.has(ref.part)) {
        throw new Error(`A pasted mate names part ${JSON.stringify(ref.part)}, which is not in the assembly`)
      }
    }
    const label = pasted.mate.label?.trim() ? pasted.mate.label : defaultMateName(next, pasted.mate.kind)
    const feature: AssemblyFeature = { id: pasted.id, kind: 'mate', mate: { ...pasted.mate, label } }
    next = { ...next, features: [...features(next), feature] }
  }
  return next
}

export function removeMate(doc: AssemblyDoc, featureId: string): AssemblyDoc {
  return {
    ...doc,
    features: features(doc).filter(f => !(f.kind === 'mate' && f.id === featureId)),
  }
}

function updateMateFeature(
  doc: AssemblyDoc,
  featureId: string,
  patch: (mate: MateFeatureDef) => MateFeatureDef,
): AssemblyDoc {
  return {
    ...doc,
    features: features(doc).map(f => {
      if (f.kind !== 'mate' || f.id !== featureId || !f.mate) return f
      return { ...f, mate: patch(f.mate) }
    }),
  }
}

// Restore a whole mate def to a prior snapshot. The inline editor's Cancel path
// reverts every live edit (refs, params) it applied since editing began.
export function replaceMate(doc: AssemblyDoc, featureId: string, def: MateFeatureDef): AssemblyDoc {
  return updateMateFeature(doc, featureId, () => ({ ...def }))
}

// Rename a mate. An empty/undefined label re-mints and stores a fresh stable
// default rather than deleting the key, so a cleared name cannot drift back to
// a render ordinal either. A YAML round-trip must not leave `null`.
export function setMateLabel(doc: AssemblyDoc, featureId: string, label: string | undefined): AssemblyDoc {
  return updateMateFeature(doc, featureId, m => {
    const next = { ...m }
    if (label && label.trim()) next.label = label
    else next.label = defaultMateName(doc, m.kind, featureId)
    return next
  })
}

/** Write a picked reference into one of the mate's two slots. */
export function setMateRef(
  doc: AssemblyDoc,
  featureId: string,
  field: MateRefField,
  ref: MateRef,
): AssemblyDoc {
  return updateMateFeature(doc, featureId, m => ({ ...m, [field]: { ...ref } }))
}

/**
 * Release one slot back to its freshly-authored state. The mate keeps its other
 * reference and its parameters: only the named pick goes away, so a re-solve
 * simply stops constraining with this half and the user can pick a new one.
 */
export function clearMateRef(
  doc: AssemblyDoc,
  featureId: string,
  field: MateRefField,
): AssemblyDoc {
  return setMateRef(doc, featureId, field, EMPTY_MATE_REF)
}

/**
 * The tunable half of a mate: `kind` and the two refs have their own setters.
 * Bounded by what `encodeMateInput` puts on the wire (see utils/mateKinds.ts).
 */
export type MateParamPatch = Partial<
  Pick<MateFeatureDef, 'flip' | 'ratio' | 'offset' | 'radius' | 'angle' | 'limit_min' | 'limit_max'>
>

/**
 * Apply a parameter patch to a mate definition. An `undefined` value deletes the
 * key rather than storing it: the doc is serialized to YAML, where a
 * present-but-undefined field round-trips as `null` and reads back as a value
 * the solver would use.
 */
function applyMatePatch(mate: MateFeatureDef, patch: MateParamPatch): MateFeatureDef {
  const next: MateFeatureDef = { ...mate, ...patch }
  for (const key of Object.keys(patch) as (keyof MateParamPatch)[]) {
    if (patch[key] === undefined) delete next[key]
  }
  return next
}

/**
 * Patch a mate's parameters. An `undefined` value deletes the key (see
 * applyMatePatch).
 */
export function updateMate(
  doc: AssemblyDoc,
  featureId: string,
  patch: MateParamPatch,
): AssemblyDoc {
  return updateMateFeature(doc, featureId, m => applyMatePatch(m, patch))
}

// ─── Reordering ───

// Move the feature `movingId` so it sits immediately before `beforeId` in the
// document's authored feature order, or at the end of its own kind group when
// `beforeId` is null. Feature-array order IS the assembly's authored order (the
// tree renders it and the solver applies mates in it), so a tree drag-reorder is
// just a splice here. A no-op when the moving feature is absent, when it is
// dropped onto itself, or when the named target vanished between grab and drop.
export function reorderFeature(
  doc: AssemblyDoc,
  movingId: string,
  beforeId: string | null,
): AssemblyDoc {
  const list = features(doc)
  const from = list.findIndex(f => f.id === movingId)
  if (from < 0 || beforeId === movingId) return doc
  const moving = list[from]
  const without = list.filter((_, i) => i !== from)
  let insertAt: number
  if (beforeId === null) {
    // Land past the last sibling of the same kind, so a part dropped below the
    // last row stays among the parts and a mate stays among the mates rather
    // than sinking to the bottom of the whole feature list.
    let last = -1
    without.forEach((f, i) => { if (f.kind === moving.kind) last = i })
    insertAt = last + 1
  } else {
    insertAt = without.findIndex(f => f.id === beforeId)
    if (insertAt < 0) return doc
  }
  const next = [...without.slice(0, insertAt), moving, ...without.slice(insertAt)]
  return { ...doc, features: next }
}

// The feature id of the part_instance carrying `handle`, if any. The tree keys
// part rows by handle, not feature id, so a part drag arrives in handle space.
function featureIdForInstance(doc: AssemblyDoc, handle: string): string | undefined {
  return features(doc).find(f => f.kind === 'part_instance' && f.instance?.handle === handle)?.id
}

// Reorder a part instance (by its handle) to sit before the instance carrying
// `beforeHandle`, or last among the parts when null. Resolves both handles to
// their feature ids and defers to reorderFeature; a stale `beforeHandle` no-ops.
export function moveInstance(
  doc: AssemblyDoc,
  movingHandle: string,
  beforeHandle: string | null,
): AssemblyDoc {
  const movingId = featureIdForInstance(doc, movingHandle)
  if (!movingId) return doc
  if (beforeHandle === null) return reorderFeature(doc, movingId, null)
  const beforeId = featureIdForInstance(doc, beforeHandle)
  if (!beforeId) return doc
  return reorderFeature(doc, movingId, beforeId)
}

// Reorder a mate (by feature id) before `beforeId`, or last among the mates when
// null. Mate rows are already keyed by feature id, so this is a thin pass-through.
export function moveMate(
  doc: AssemblyDoc,
  movingId: string,
  beforeId: string | null,
): AssemblyDoc {
  return reorderFeature(doc, movingId, beforeId)
}
