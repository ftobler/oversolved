// The assembly clipboard's format and its pure operations: build a clip from
// selected part instances, parse one back, and plan the paste against the open
// assembly. A clip holds document references, not geometry: each row names the
// part (or sub-assembly) document by `doc_id` and the pose it was drawn at, so
// a paste into another assembly of the same workspace places new instances of
// the same documents where the copies stood, or under the cursor: the clip also
// carries the middle of the copied parts, which the document ids cannot give a
// paste once the source is deleted or belongs to another assembly.
//
// The mate carry rule is the sketch carry rule for assemblies: a mate rides
// along only when both of its refs name copied instances. A mate to an
// uncopied part or to the assembly frame is dropped and counted, so the copy is
// a free-floating group that keeps its internal joints. `fixed` and the part
// style (name, colour) never ride along, the Duplicate rule: a second fixed
// copy over-constrains, and a style is the source instance's own. The page fixes
// the first part pasted into an empty assembly (`fixFirstPart`).

import type { AssemblyDoc, MateFeature, MateFeatureDef, MateKind, MateRef, Transform3D } from '@/types/cad'
import { MATE_KINDS } from '@/utils/mateKinds'
import { mintFeatureId, mintInstanceHandle } from '@/utils/assemblyMutations'
import type { AddPartInput } from '@/utils/assemblyOperations'
import {
  CLIPBOARD_VERSION, checkEnvelope, isRecord, parseJsonText, type RawRow,
} from '@/utils/clipboard/envelope'
import { boundsCentre, computeVertexBounds } from '@/utils/geometry/vertexBounds'
import { transformTranslation, translateTransform, type Vec3 } from '@/utils/transform3d'

export interface AssemblyClipPart {
  // The source handle: the clip-local id the carried mates name.
  key: string
  doc_id: string
  // One body inside the document; absent on older clips (legacy single-part).
  part_id?: string
  // Provenance, as PartInstance keeps it.
  doc_rev: number
  // The drawn pose at copy time.
  transform: Transform3D
}

export interface AssemblyPartsClip {
  oversolved: typeof CLIPBOARD_VERSION
  kind: 'assembly-parts'
  // The source workspace, read only to word a refusal: parts of another
  // workspace are not live here, and the toast says why.
  workspace: string
  // The middle of the box around the parts as drawn, in assembly millimetres.
  // Absent in an older or hand-written clip; read it through assemblyClipCentre.
  center?: Vec3
  parts: AssemblyClipPart[]
  // Carried mates, refs naming parts by `key`; no id and no label, the paste
  // mints both.
  mates: MateFeatureDef[]
}

export interface BuiltAssemblyClip {
  clip: AssemblyPartsClip
  // Mates that touched a copied part but not only copied parts.
  droppedMates: number
}

export const NOT_OURS = 'The clipboard does not hold Oversolved assembly parts.'
export const OTHER_WORKSPACE = 'These parts belong to another workspace.'

function partInvalid(key: string, detail: string): string {
  return `Part ${key} in the clipboard is not valid: ${detail}.`
}

function mateInvalid(index: number, detail: string): string {
  return `Mate ${index + 1} in the clipboard is not valid: ${detail}.`
}

function instancesInOrder(doc: AssemblyDoc): { handle: string; doc_id: string; part_id?: string; doc_rev: number; transform: Transform3D }[] {
  return (doc.features ?? []).flatMap(feature => (
    feature.kind === 'part_instance' && feature.instance ? [feature.instance] : []
  ))
}

/**
 * Build the clip for `handles` of `doc`, in document order. `poses` is the drawn
 * pose by handle (the settled solve), so a copy taken mid-settle matches what
 * the user sees; a handle without one keeps its stored seed. `center` is the
 * middle of the parts at those poses, null when nothing could measure it.
 * Returns null when none of the handles names an instance, which is "nothing to
 * copy".
 */
export function buildAssemblyClip(
  doc: AssemblyDoc,
  handles: Iterable<string>,
  poses: Readonly<Record<string, Transform3D>>,
  workspace: string,
  center: Vec3 | null,
): BuiltAssemblyClip | null {
  const wanted = new Set(handles)
  const parts: AssemblyClipPart[] = instancesInOrder(doc)
    .filter(instance => wanted.has(instance.handle))
    .map(instance => ({
      key: instance.handle,
      doc_id: instance.doc_id,
      ...(instance.part_id !== undefined && { part_id: instance.part_id }),
      doc_rev: instance.doc_rev,
      transform: { ...(poses[instance.handle] ?? instance.transform) },
    }))
  if (parts.length === 0) return null
  const copied = new Set(parts.map(part => part.key))

  const mates: MateFeatureDef[] = []
  let droppedMates = 0
  for (const feature of doc.features ?? []) {
    if (feature.kind !== 'mate' || !feature.mate) continue
    const inA = copied.has(feature.mate.ref_a.part)
    const inB = copied.has(feature.mate.ref_b.part)
    if (inA && inB) {
      // The keys are the source handles, so the refs are already in clip
      // terms; only the label is the source document's own.
      const { label: _label, ...carried } = feature.mate
      mates.push(structuredClone(carried))
    } else if (inA || inB) {
      droppedMates += 1
    }
  }
  return {
    clip: {
      oversolved: CLIPBOARD_VERSION, kind: 'assembly-parts', workspace, ...(center && { center }), parts, mates,
    },
    droppedMates,
  }
}

/** The point of a clip that lands under the cursor: its own centre, or the
 *  middle of the part origins when it carries none. */
export function assemblyClipCentre(clip: AssemblyPartsClip): Vec3 {
  // A clip always holds a part with a finite pose, so the origins have a box.
  return clip.center ?? boundsCentre(computeVertexBounds(clip.parts.map(part => transformTranslation(part.transform)))!)
}

/** The readable text the Copy command puts on the clipboard, indented so a
 *  user or an LLM can read and edit it, like the sketch clip. */
export function serializeAssemblyClip(clip: AssemblyPartsClip): string {
  return JSON.stringify(clip, null, 2)
}

const TRANSFORM_KEYS = ['tx', 'ty', 'tz', 'qx', 'qy', 'qz', 'qw'] as const

function readTransform(raw: unknown): Transform3D | null {
  if (!isRecord(raw)) return null
  const finite = (key: typeof TRANSFORM_KEYS[number]): number | null => {
    const value = raw[key]
    return typeof value === 'number' && Number.isFinite(value) ? value : null
  }
  const [tx, ty, tz, qx, qy, qz, qw] = TRANSFORM_KEYS.map(finite)
  if (tx === null || ty === null || tz === null || qx === null || qy === null || qz === null || qw === null) {
    return null
  }
  return { tx, ty, tz, qx, qy, qz, qw }
}

function readCenter(raw: unknown): Vec3 | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null
  return raw.every(value => typeof value === 'number' && Number.isFinite(value)) ? raw as Vec3 : null
}

const isNumberOrExpr = (value: unknown): boolean => (
  (typeof value === 'number' && Number.isFinite(value)) || typeof value === 'string'
)

// The MateRef fields a clip may carry, beside the required part and anchor.
// The descriptors are passed through: the engine's own parse is their gate.
const REF_OPTIONAL = ['anchor_descriptor', 'axis_anchor', 'axis_descriptor'] as const

function readRef(raw: unknown, keys: ReadonlySet<string>, index: number, field: string): MateRef | { reason: string } {
  if (!isRecord(raw) || typeof raw.part !== 'string' || typeof raw.anchor !== 'string' || raw.anchor === '') {
    return { reason: mateInvalid(index, `${field} is not a part and anchor`) }
  }
  // A hand edit that points a mate outside the copy would land a joint to
  // whatever part happens to carry that handle in the target assembly.
  if (!keys.has(raw.part)) {
    return { reason: mateInvalid(index, `${field} names ${raw.part}, which is not in the copied parts`) }
  }
  const ref: MateRef = { part: raw.part, anchor: raw.anchor }
  for (const key of REF_OPTIONAL) {
    if (raw[key] !== undefined) Object.assign(ref, { [key]: raw[key] })
  }
  if (ref.axis_anchor !== undefined && typeof ref.axis_anchor !== 'string') {
    return { reason: mateInvalid(index, `${field}.axis_anchor must be a string`) }
  }
  return ref
}

function readMate(raw: unknown, keys: ReadonlySet<string>, index: number): MateFeatureDef | { reason: string } {
  if (!isRecord(raw) || typeof raw.kind !== 'string') return { reason: mateInvalid(index, 'the mate row is malformed') }
  if (!MATE_KINDS.includes(raw.kind as MateKind)) return { reason: mateInvalid(index, `unknown kind ${raw.kind}`) }
  const refA = readRef(raw.ref_a, keys, index, 'ref_a')
  if ('reason' in refA) return refA
  const refB = readRef(raw.ref_b, keys, index, 'ref_b')
  if ('reason' in refB) return refB
  const mate: MateFeatureDef = { kind: raw.kind as MateKind, ref_a: refA, ref_b: refB }
  if (raw.flip !== undefined) {
    if (typeof raw.flip !== 'boolean') return { reason: mateInvalid(index, 'flip must be true or false') }
    mate.flip = raw.flip
  }
  if (raw.ratio !== undefined) {
    if (typeof raw.ratio !== 'number' || !Number.isFinite(raw.ratio)) {
      return { reason: mateInvalid(index, 'ratio must be a finite number') }
    }
    mate.ratio = raw.ratio
  }
  for (const key of ['angle', 'radius', 'limit_min', 'limit_max'] as const) {
    if (raw[key] === undefined) continue
    if (!isNumberOrExpr(raw[key])) return { reason: mateInvalid(index, `${key} must be a number`) }
    mate[key] = raw[key] as number | string
  }
  if (raw.offset !== undefined) {
    if (!isNumberOrExpr(raw.offset) && !isRecord(raw.offset)) {
      return { reason: mateInvalid(index, 'offset must be a number or an {x, y, z} vector') }
    }
    mate.offset = structuredClone(raw.offset) as MateFeatureDef['offset']
  }
  return mate
}

function readPart(raw: RawRow | unknown, keys: Set<string>): AssemblyClipPart | { reason: string } {
  if (!isRecord(raw) || typeof raw.key !== 'string' || raw.key === '') {
    return { reason: partInvalid(String(isRecord(raw) ? raw.key : raw), 'the part row is malformed') }
  }
  if (keys.has(raw.key)) return { reason: partInvalid(raw.key, 'the key appears twice') }
  if (typeof raw.doc_id !== 'string' || raw.doc_id === '') {
    return { reason: partInvalid(raw.key, 'doc_id must name a document') }
  }
  if (typeof raw.doc_rev !== 'number' || !Number.isInteger(raw.doc_rev) || raw.doc_rev < 0) {
    return { reason: partInvalid(raw.key, 'doc_rev must be a whole number') }
  }
  if (raw.part_id !== undefined && (typeof raw.part_id !== 'string' || raw.part_id === '')) {
    return { reason: partInvalid(raw.key, 'part_id must be a non-empty string when present') }
  }
  const transform = readTransform(raw.transform)
  if (transform === null) return { reason: partInvalid(raw.key, 'transform must hold seven finite numbers') }
  keys.add(raw.key)
  return {
    key: raw.key,
    doc_id: raw.doc_id,
    ...(raw.part_id !== undefined && { part_id: raw.part_id as string }),
    doc_rev: raw.doc_rev,
    transform,
  }
}

/** The structural gate a clip passes on the way in. Unknown fields are dropped
 *  rather than copied into the document. */
export function validateAssemblyClip(raw: unknown): AssemblyPartsClip | { reason: string } {
  const envelope = checkEnvelope(raw, 'assembly-parts', { notOurs: NOT_OURS, noun: 'parts' })
  if (!envelope.ok) return { reason: envelope.reason }
  const value = envelope.row
  if (typeof value.workspace !== 'string' || !Array.isArray(value.parts) || !Array.isArray(value.mates)) {
    return { reason: NOT_OURS }
  }
  if (value.parts.length === 0) return { reason: 'The clipboard holds no assembly parts.' }
  const center = value.center === undefined ? undefined : readCenter(value.center)
  if (center === null) {
    return { reason: 'The parts in the clipboard are not valid: center must hold three finite numbers.' }
  }
  const keys = new Set<string>()
  const parts: AssemblyClipPart[] = []
  for (const row of value.parts) {
    const part = readPart(row, keys)
    if ('reason' in part) return part
    parts.push(part)
  }
  const mates: MateFeatureDef[] = []
  for (const [index, row] of value.mates.entries()) {
    const mate = readMate(row, keys, index)
    if ('reason' in mate) return mate
    mates.push(mate)
  }
  return {
    oversolved: CLIPBOARD_VERSION, kind: 'assembly-parts', workspace: value.workspace, ...(center && { center }), parts, mates,
  }
}

/** Parse clipboard text into an assembly clip, or the sentence the toast shows. */
export function parseAssemblyClip(text: string): AssemblyPartsClip | { reason: string } {
  const parsed = parseJsonText(text)
  return parsed === null ? { reason: NOT_OURS } : validateAssemblyClip(parsed.value)
}

export interface AssemblyPasteContext {
  doc: AssemblyDoc
  // The open workspace; a clip from another one is refused by name.
  workspace: string
  // The live entries a pasted instance may name. Null while the list has not
  // landed: the engine-side preflight is then the only id gate, as for add_part.
  knownPartIds: ReadonlySet<string> | null
  knownAssemblyIds: ReadonlySet<string> | null
  nameOf: (docId: string) => string | undefined
  // The part picker's cycle rule, so a pasted sub-assembly that contains this
  // assembly is refused in the picker's words.
  cycleReasonFor: (docId: string) => string | undefined
  // Injected for deterministic tests; default to the editor's minting.
  mintHandle?: (doc: AssemblyDoc, taken: ReadonlySet<string>) => string
  mintId?: () => string
}

export interface AssemblyPastePlan {
  parts: AddPartInput[]
  mates: MateFeature[]
  // The new instance handles, in clip order, for the selection after the paste.
  handles: string[]
}

// Only `part` moves. Anchor ids are local to the document the instance names
// (a sub-assembly's composite `<childHandle>/<anchor>` names its own inner
// child), and the pasted instance names the same document, so they stay.
function rekeyRef(ref: MateRef, handles: ReadonlyMap<string, string>): MateRef {
  return { ...ref, part: handles.get(ref.part)! }
}

/**
 * Plan the paste of `clip` into the open assembly: check every document it
 * names (all or none), mint new handles and feature ids, and rewrite the
 * carried mates onto the new handles. Every part moves by the one `shift`, so a
 * multi-part copy keeps its layout; without one the pose is the clip's own and
 * the copy lands exactly on its source.
 */
export function planAssemblyPaste(
  clip: AssemblyPartsClip,
  ctx: AssemblyPasteContext,
  shift: Vec3 | null = null,
): AssemblyPastePlan | { reason: string } {
  for (const part of clip.parts) {
    const cycle = ctx.cycleReasonFor(part.doc_id)
    if (cycle !== undefined) return { reason: cycle }
    if (ctx.knownPartIds === null) continue
    if (ctx.knownPartIds.has(part.doc_id) || ctx.knownAssemblyIds?.has(part.doc_id)) continue
    if (clip.workspace !== ctx.workspace) return { reason: OTHER_WORKSPACE }
    const name = ctx.nameOf(part.doc_id)
    return {
      reason: name === undefined
        ? 'A copied part no longer exists in this workspace.'
        : `Part ${name} no longer exists in this workspace.`,
    }
  }

  const mintHandle = ctx.mintHandle ?? mintInstanceHandle
  const mintId = ctx.mintId ?? mintFeatureId
  const takenIds = new Set((ctx.doc.features ?? []).map(feature => feature.id))
  const nextId = (): string => {
    let id = mintId()
    while (takenIds.has(id)) id = mintId()
    takenIds.add(id)
    return id
  }

  const handleByKey = new Map<string, string>()
  const minted = new Set<string>()
  const parts: AddPartInput[] = clip.parts.map(part => {
    const handle = mintHandle(ctx.doc, minted)
    minted.add(handle)
    handleByKey.set(part.key, handle)
    return {
      docId: part.doc_id,
      docRev: part.doc_rev,
      ...(part.part_id !== undefined && { partId: part.part_id }),
      handle,
      featureId: nextId(),
      transform: shift ? translateTransform(part.transform, shift) : { ...part.transform },
    }
  })
  const mates: MateFeature[] = clip.mates.map(mate => ({
    id: nextId(),
    mate: { ...structuredClone(mate), ref_a: rekeyRef(mate.ref_a, handleByKey), ref_b: rekeyRef(mate.ref_b, handleByKey) },
  }))
  return { parts, mates, handles: [...minted] }
}

/** The toast after a copy, e.g. "Copied 2 parts and 1 mate; 3 mates to other
 *  parts were not copied." */
export function assemblyCopyMessage(parts: number, mates: number, dropped: number): string {
  const partText = `${parts} ${parts === 1 ? 'part' : 'parts'}`
  const head = mates > 0
    ? `Copied ${partText} and ${mates} ${mates === 1 ? 'mate' : 'mates'}`
    : `Copied ${partText}`
  if (dropped === 0) return `${head}.`
  return `${head}; ${dropped} ${dropped === 1 ? 'mate' : 'mates'} to other parts ${dropped === 1 ? 'was' : 'were'} not copied.`
}
