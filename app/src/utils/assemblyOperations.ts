// The assembly editor's document-operation policy, in one declarative table.
//
// Each entry answers three questions that used to live only in prose comments
// inside AssemblyEditor.tsx and were re-derived by every handler:
//   - bake: send the solved transforms with the mutation so Rust bakes first?
//   - undo: a one-shot step, or fold into the open editor's coalescing session?
//   - solve: re-solve now, owe the solve to the armed field, or do neither?
//
// This module does NOT apply the document change. Rust owns the live document
// and its reducers; the preflight here only answers what needs the workspace
// (the cycle and live-entry guards, the empty-rebind rule, the doc-resolved
// label), and the engine's applied result is the one change/no-op decision.
// The TypeScript reducers survive in `testing/assemblyPlanOracle.ts`, where the
// parity and operation tests use them as the oracle.

import type { AssemblyDoc, MateFeature, MateKind, MateRef, MateRefField, Transform3D } from '@/types/cad'
import { ASSEMBLY_UNDO_LABELS, type AssemblyUndoLabel } from '@/utils/core/assemblyUndoLabels'
import { circularAssemblyRefusal, cyclePath } from '@/workspace/refs'
import type { ReferenceEdges } from '@/workspace/types'
import {
  matePatchWire,
  type AddPartWire,
  type AssemblyMutationWire,
  type BakeWire,
} from '@/utils/assemblyMutationWire'
import { findInstance, snappedAlignRotation, type EulerDeg, type MateParamPatch } from '@/utils/assemblyMutations'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'

export type AssemblyUndoPolicy = 'one-shot' | 'fold'
/** `defer` solves now, or when an armed mate field closes: a solve drops the
 *  candidates that field is choosing from. */
export type AssemblySolvePolicy = 'solve' | 'defer' | 'skip'

// The payload each operation reads. Keeping them in one map makes the
// operation id an enumerable union and gives runAssemblyOperation a typed input
// for whatever name a command carries.
export interface AddPartInput {
  docId: string
  docRev: number
  partId?: string
  handle?: string
  featureId?: string
  transform?: Transform3D
  fixed?: boolean
}

export interface AssemblyOperationInputs {
  add_part: AddPartInput
  // The batch twin: the split STEP import places one instance per solid through
  // it, so the whole import is one undo entry and one solve.
  add_parts: readonly AddPartInput[]
  // The clipboard paste: instances and the mates internal to the copy, every
  // handle and id minted by the page so it can select the pasted rows.
  paste_parts: { parts: readonly AddPartInput[]; mates: readonly MateFeature[] }
  // The UI names one handle; the drive also authors the copy's ids (D10).
  duplicate_part: string | { handle: string; newHandle?: string; featureId?: string }
  align_part: { handle: string }
  delete_part: string
  set_part_visible: { handle: string; visible: boolean }
  set_builtin_visible: { id: string; visible: boolean }
  set_part_fixed: { handle: string; fixed: boolean }
  set_part_fixed_oneshot: { handle: string; fixed: boolean }
  set_part_position: { handle: string; pos: { tx: number; ty: number; tz: number } }
  set_part_rotation: { handle: string; euler: EulerDeg }
  set_part_doc: { handle: string; docId: string; partId?: string }
  add_mate: {
    kind: MateKind
    id: string
    label?: string
    ref_a?: MateRef
    ref_b?: MateRef
    patch?: MateParamPatch
  }
  // The one ref write the editor's aim commit and the drive share (D9). `snap`
  // is the editor's completing-pick pose for the moving instance, written in the
  // same step so undo restores ref, params and pose together. The drive never
  // sends one: a headless author either captures the seed pose or leaves the
  // ordinary solve to move the part.
  set_mate_ref: {
    id: string
    field: MateRefField
    ref: MateRef
    patch?: MateParamPatch
    snap?: { handle: string; transform: Transform3D }
  }
  // The chip's Remove: release one slot without touching its sibling or params.
  clear_mate_ref: { id: string; field: MateRefField }
  delete_mate: string
  update_mate: { id: string; patch: MateParamPatch }
  reorder_part: { movingHandle: string; beforeHandle: string | null }
  reorder_mate: { movingId: string; beforeId: string | null }
  rename_mate: { id: string; label: string | undefined }
}

export type AssemblyOperationId = keyof AssemblyOperationInputs

export interface AssemblyOperationDef<I> {
  readonly id: AssemblyOperationId
  /**
   * A constant for every operation but one. The built-in visibility row is
   * shared by the origin and the planes, so its label is resolved from the
   * document: the undo tooltip must name the reference geometry that was
   * hidden, not whatever one of the two the table happened to pick.
   */
  readonly label: AssemblyUndoLabel | ((doc: AssemblyDoc, input: I) => AssemblyUndoLabel)
  readonly bake: boolean
  readonly undo: AssemblyUndoPolicy
  readonly solve: AssemblySolvePolicy
}

// One operation covers every built-in, but only the planes still have a tree
// eye; the origin's write is refused before it can earn an undo entry. The label
// is the only cell that reads the document, which is where the feature's kind
// lives; an id naming neither is a stale row whose toggle is a no-op anyway, and
// gets the generic wording rather than a claim about the wrong geometry.
function builtinVisibilityLabel(doc: AssemblyDoc, id: string): AssemblyUndoLabel {
  const feature = (doc.features ?? []).find(f => f.id === id)
  if (feature?.kind === 'origin') return ASSEMBLY_UNDO_LABELS.toggleOriginVisibility
  if (feature?.kind === 'plane') return ASSEMBLY_UNDO_LABELS.togglePlaneVisibility
  return ASSEMBLY_UNDO_LABELS.toggleBuiltinVisibility
}

// The one place the three policy cells are stated. `set_part_fixed` and
// `set_part_fixed_oneshot` share their reducer and differ only in `undo`: that
// is exactly the difference the tree's options menu used to encode by hand.
export const ASSEMBLY_OPERATIONS: {
  readonly [K in AssemblyOperationId]: AssemblyOperationDef<AssemblyOperationInputs[K]>
} = {
  add_part: {
    id: 'add_part', label: ASSEMBLY_UNDO_LABELS.addPart, bake: true, undo: 'one-shot', solve: 'solve',
  },
  add_parts: {
    // The batch is add_part repeated: the bake runs once for the whole set, the
    // set is one undo entry and one solve. The split STEP import and the array
    // dialog's confirm are its callers.
    id: 'add_parts', label: ASSEMBLY_UNDO_LABELS.addPart, bake: true, undo: 'one-shot', solve: 'solve',
  },
  paste_parts: {
    // add_parts plus the carried mates: one bake, one undo entry, one solve.
    id: 'paste_parts', label: ASSEMBLY_UNDO_LABELS.pasteParts, bake: true, undo: 'one-shot', solve: 'solve',
  },
  duplicate_part: {
    id: 'duplicate_part', label: ASSEMBLY_UNDO_LABELS.duplicatePart, bake: true, undo: 'one-shot', solve: 'solve',
  },
  align_part: {
    id: 'align_part', label: ASSEMBLY_UNDO_LABELS.alignPart, bake: true, undo: 'one-shot', solve: 'solve',
  },
  delete_part: {
    id: 'delete_part', label: ASSEMBLY_UNDO_LABELS.deletePart, bake: true, undo: 'one-shot', solve: 'solve',
  },
  set_part_visible: {
    // Visibility moves nothing on screen, so it neither bakes nor re-solves.
    id: 'set_part_visible', label: ASSEMBLY_UNDO_LABELS.toggleVisibility, bake: false, undo: 'one-shot', solve: 'skip',
  },
  set_builtin_visible: {
    // A reference plane is a pure render change: no bake, no solve.
    id: 'set_builtin_visible',
    label: (doc, input) => builtinVisibilityLabel(doc, input.id),
    bake: false, undo: 'one-shot', solve: 'skip',
  },
  set_part_fixed: {
    // The flag changes the freedom of this part and of everything mated to it,
    // which only a solve can measure. The bake starts that solve from the poses
    // on screen, so nothing moves. The editor checkbox folds into the session's
    // step.
    id: 'set_part_fixed', label: ASSEMBLY_UNDO_LABELS.fixUnfixPart, bake: true, undo: 'fold', solve: 'defer',
  },
  set_part_fixed_oneshot: {
    // The options-menu toggle is a structural op: its own step even while an
    // editor session is open.
    id: 'set_part_fixed_oneshot', label: ASSEMBLY_UNDO_LABELS.fixUnfixPart, bake: true, undo: 'one-shot', solve: 'defer',
  },
  set_part_position: {
    id: 'set_part_position', label: ASSEMBLY_UNDO_LABELS.setPosition, bake: true, undo: 'fold', solve: 'solve',
  },
  set_part_rotation: {
    id: 'set_part_rotation', label: ASSEMBLY_UNDO_LABELS.setRotation, bake: true, undo: 'fold', solve: 'solve',
  },
  set_part_doc: {
    // A rebind changes the geometry behind the placement, so the bake keeps the
    // pose on screen as the placement seed and the solve re-resolves every mate
    // that names this instance. It FOLDS like the other instance-editor
    // controls: a pick inside the open editor must be reverted by that editor's
    // Cancel. With no session open (the store path, the headless host) the fold
    // policy still lands as its own step.
    id: 'set_part_doc', label: ASSEMBLY_UNDO_LABELS.setPartDoc, bake: true, undo: 'fold', solve: 'solve',
  },
  add_mate: {
    // An unreferenced mate has nothing to constrain: the editor opens and arms
    // a field, and the solve lands when that field closes.
    id: 'add_mate', label: ASSEMBLY_UNDO_LABELS.addMate, bake: false, undo: 'one-shot', solve: 'skip',
  },
  set_mate_ref: {
    // One ref write shared by the editor's aim commit and the drive. It folds
    // like the mate parameter edit it always rides with, and defers the solve
    // while a chip is armed (the aim commit's contract). The editor's snapped
    // pose for the moving instance rides the same step, so one undo puts both
    // the reference and the part back; a `fixed` instance keeps its authored
    // seed (the reducer's transform guard), which is why the store never picks
    // one as the mover.
    id: 'set_mate_ref', label: ASSEMBLY_UNDO_LABELS.pickMateReference, bake: false, undo: 'fold', solve: 'defer',
  },
  clear_mate_ref: {
    // A released slot leaves a half-empty mate, which the solve treats like a
    // freshly added one: stale but not an error, with no constraint to apply.
    // Re-solving settles the part the mate used to bind instead of leaving it
    // parked where the dead constraint last put it.
    id: 'clear_mate_ref', label: ASSEMBLY_UNDO_LABELS.clearMateRef, bake: false, undo: 'one-shot', solve: 'solve',
  },
  delete_mate: {
    id: 'delete_mate', label: ASSEMBLY_UNDO_LABELS.deleteMate, bake: true, undo: 'one-shot', solve: 'solve',
  },
  update_mate: {
    // A mate parameter edit must NOT bake: baking would fold the previous
    // solve's roll into the seed and the solver's seed-relative angle would
    // compound every keystroke. The solve is owed while a chip is armed.
    id: 'update_mate', label: ASSEMBLY_UNDO_LABELS.editMate, bake: false, undo: 'fold', solve: 'defer',
  },
  reorder_part: {
    // Reordering is a pure authored-order edit: no geometry moves, no solve.
    id: 'reorder_part', label: ASSEMBLY_UNDO_LABELS.reorderPart, bake: false, undo: 'one-shot', solve: 'skip',
  },
  reorder_mate: {
    id: 'reorder_mate', label: ASSEMBLY_UNDO_LABELS.reorderMate, bake: false, undo: 'one-shot', solve: 'skip',
  },
  rename_mate: {
    id: 'rename_mate', label: ASSEMBLY_UNDO_LABELS.renameMate, bake: false, undo: 'one-shot', solve: 'skip',
  },
}

// The context and effects an operation runs against. `doc` and `transforms` are
// the page's live state at the moment of the call; the four effects are the
// only ways an operation is allowed to touch the editor.
export interface AssemblyOperationContext {
  doc: AssemblyDoc | null
  transforms: Record<string, Transform3D>
  /** Handles the last solve moved. Absent means no report was available, in
   *  which case the bake writes every solved pose. */
  moved?: ReadonlySet<string>
  // I8's live-part set: the ids `add_part` is allowed to reference. Optional so
  // an unscoped caller (the store's delete path) needs no workspace.
  knownPartIds?: ReadonlySet<string>
  // The live assembly entries a sub-assembly can name.
  knownAssemblyIds?: ReadonlySet<string>
  // The reference graph the cycle rule walks.
  references?: ReferenceEdges
  nameOf?: (docId: string) => string | undefined
  /** The open assembly's own doc id, so a `set_part_doc` cannot point an
   *  instance at the assembly that owns it. Absent in the headless session,
   *  where the assembly has no workspace identity. */
  assemblyDocId?: string
}

/** The live document the engine holds. It is authoritative over `doc`: two
 *  operations in one handler compose because the second reads the first's
 *  result, not the React mirror an effect has not published yet. */
export interface AssemblyOperationHost extends AssemblyOperationContext {
  liveDoc: () => AssemblyDoc | null
  applySession: (label: AssemblyUndoLabel, mutation: AssemblyMutationWire) => boolean
  applyOneShot: (label: AssemblyUndoLabel, mutation: AssemblyMutationWire) => boolean
  requestSolve: () => void
  requestSolveOrDefer: () => void
}

/**
 * The first part of an assembly arrives fixed, so the rest has something to
 * stand on; the user may unfix it and nothing puts the flag back. Only the page's
 * insert and paste call this: a script states `fixed` itself. A part that
 * already states the flag keeps its value.
 */
export function fixFirstPart(doc: AssemblyDoc, parts: readonly AddPartInput[]): readonly AddPartInput[] {
  if (parts.length === 0 || (doc.features ?? []).some(f => f.kind === 'part_instance')) return parts
  const [first, ...rest] = parts
  return [{ ...first, fixed: first.fixed ?? true }, ...rest]
}

function addPartWire(part: AddPartInput): AddPartWire {
  return {
    docId: part.docId,
    docRev: part.docRev,
    ...(part.partId !== undefined && { partId: part.partId }),
    ...(part.handle !== undefined && { handle: part.handle }),
    ...(part.featureId !== undefined && { featureId: part.featureId }),
    ...(part.transform !== undefined && { transform: part.transform }),
    ...(part.fixed !== undefined && { fixed: part.fixed }),
  }
}

/**
 * Build the engine payload for one operation. `label` is only carried by the
 * built-in visibility write, whose undo text names the resolved row; every
 * other label is the Rust variant's own and the two are pinned by
 * `assemblyUndoLabels`.
 *
 * A bake-flagged operation carries `transforms` and `moved` so Rust reproduces
 * the plan's bake-then-apply order. `moved` absent means no report reached the
 * page and the bake writes every solved pose; an empty list writes none.
 */
export function buildAssemblyMutation<K extends AssemblyOperationId>(
  id: K,
  input: AssemblyOperationInputs[K],
  label: AssemblyUndoLabel,
  ctx: {
    transforms: Record<string, Transform3D>
    moved?: ReadonlySet<string>
    doc?: AssemblyDoc | null
  },
): AssemblyMutationWire {
  const bake = (): BakeWire => ({
    transforms: ctx.transforms,
    ...(ctx.moved !== undefined && { moved: [...ctx.moved] }),
  })
  switch (id) {
    case 'add_part':
      return { type: 'add_part', ...addPartWire(input as AddPartInput), ...bake() }
    case 'add_parts':
      return {
        type: 'add_parts',
        parts: (input as readonly AddPartInput[]).map(addPartWire),
        ...bake(),
      }
    case 'paste_parts': {
      const value = input as AssemblyOperationInputs['paste_parts']
      return {
        type: 'paste_parts',
        parts: value.parts.map(addPartWire),
        mates: value.mates.map(mate => ({ id: mate.id, mate: mate.mate })),
        ...bake(),
      }
    }
    case 'duplicate_part': {
      const part = (typeof input === 'string' ? { handle: input } : input) as {
        handle: string
        newHandle?: string
        featureId?: string
      }
      return {
        type: 'duplicate_part',
        handle: part.handle,
        ...(part.newHandle !== undefined && { newHandle: part.newHandle }),
        ...(part.featureId !== undefined && { featureId: part.featureId }),
        ...bake(),
      }
    }
    case 'align_part': {
      const { handle } = input as AssemblyOperationInputs['align_part']
      const pose = ctx.transforms[handle]
        ?? (ctx.doc ? findInstance(ctx.doc, handle)?.transform : undefined)
        ?? IDENTITY_TRANSFORM
      return { type: 'align_part', handle, euler: snappedAlignRotation(pose), ...bake() }
    }
    case 'delete_part':
      return { type: 'delete_part', handle: input as string, ...bake() }
    case 'set_part_visible': {
      const value = input as AssemblyOperationInputs['set_part_visible']
      return { type: 'set_part_visible', handle: value.handle, visible: value.visible }
    }
    case 'set_builtin_visible': {
      const value = input as AssemblyOperationInputs['set_builtin_visible']
      return { type: 'set_builtin_visible', id: value.id, visible: value.visible, label }
    }
    case 'set_part_fixed': {
      const value = input as AssemblyOperationInputs['set_part_fixed']
      return { type: 'set_part_fixed', handle: value.handle, fixed: value.fixed, ...bake() }
    }
    case 'set_part_fixed_oneshot': {
      const value = input as AssemblyOperationInputs['set_part_fixed_oneshot']
      return { type: 'set_part_fixed_oneshot', handle: value.handle, fixed: value.fixed, ...bake() }
    }
    case 'set_part_position': {
      const value = input as AssemblyOperationInputs['set_part_position']
      return { type: 'set_part_position', handle: value.handle, pos: value.pos, ...bake() }
    }
    case 'set_part_rotation': {
      const value = input as AssemblyOperationInputs['set_part_rotation']
      return { type: 'set_part_rotation', handle: value.handle, euler: value.euler, ...bake() }
    }
    case 'set_part_doc': {
      const value = input as AssemblyOperationInputs['set_part_doc']
      return {
        type: 'set_part_doc',
        handle: value.handle,
        docId: value.docId,
        ...(value.partId !== undefined && { partId: value.partId }),
        ...bake(),
      }
    }
    case 'add_mate': {
      const value = input as AssemblyOperationInputs['add_mate']
      return {
        type: 'add_mate',
        kind: value.kind,
        id: value.id,
        ...(value.label !== undefined && { label: value.label }),
        ...(value.ref_a !== undefined && { ref_a: value.ref_a }),
        ...(value.ref_b !== undefined && { ref_b: value.ref_b }),
        ...(value.patch !== undefined && { patch: matePatchWire(value.patch) }),
      }
    }
    case 'set_mate_ref': {
      const value = input as AssemblyOperationInputs['set_mate_ref']
      return {
        type: 'set_mate_ref',
        id: value.id,
        field: value.field,
        ref: value.ref,
        ...(value.patch !== undefined && { patch: matePatchWire(value.patch) }),
        ...(value.snap !== undefined && { snap: value.snap }),
      }
    }
    case 'clear_mate_ref': {
      const value = input as AssemblyOperationInputs['clear_mate_ref']
      return { type: 'clear_mate_ref', id: value.id, field: value.field }
    }
    case 'delete_mate':
      return { type: 'delete_mate', id: input as string }
    case 'update_mate': {
      const value = input as AssemblyOperationInputs['update_mate']
      return { type: 'update_mate', id: value.id, patch: matePatchWire(value.patch) }
    }
    case 'reorder_part': {
      const value = input as AssemblyOperationInputs['reorder_part']
      return { type: 'reorder_part', movingHandle: value.movingHandle, beforeHandle: value.beforeHandle }
    }
    case 'reorder_mate': {
      const value = input as AssemblyOperationInputs['reorder_mate']
      return { type: 'reorder_mate', movingId: value.movingId, beforeId: value.beforeId }
    }
    case 'rename_mate': {
      const value = input as AssemblyOperationInputs['rename_mate']
      return { type: 'rename_mate', id: value.id, ...(value.label !== undefined && { label: value.label }) }
    }
  }
}

/**
 * The cycle a placement would close, by display names, or null when the target
 * is safe. Runs against the workspace reference graph, so it covers any depth;
 * parts and files never matter because only an assembly authors an assembly
 * edge. `references` is the merged map the caller holds (the stored graph plus
 * the open document's own live instance list, which is not saved yet).
 */
function cycleError(
  ctx: {
    references?: ReferenceEdges
    assemblyDocId?: string
    nameOf?: (docId: string) => string | undefined
  },
  docId: string,
  rebind: boolean,
): Error | null {
  const host = ctx.assemblyDocId
  if (host === undefined) return null
  const path = cyclePath(ctx.references ?? {}, host, docId)
  if (path === null) return null
  if (path.length === 1 && rebind) {
    // The long-standing rebind wording: pointing an instance at its own assembly
    // is the zero-length case of the same rule.
    return new Error('A part instance cannot point at the assembly it belongs to')
  }
  return new Error(circularAssemblyRefusal(host, docId, path, ctx.nameOf))
}

export interface AssemblyOperationPreflight {
  id: AssemblyOperationId
  label: AssemblyUndoLabel
  bake: boolean
  undo: AssemblyUndoPolicy
  solve: AssemblySolvePolicy
}

/**
 * Run every guard that needs the workspace and resolve the label. The document
 * change is deliberately absent: Rust applies the mutation and its applied
 * result is the single no-op decision.
 *
 * I8: `add_part` is the only site that authors an outward link, so it refuses
 * when the named doc is not a live part entry in the open workspace. The batch
 * twin `add_parts` refuses the whole set if any one id is not live, before the
 * bake or any append, so a split import can never half-land. The guard rides the
 * context because the pure mutation has no store access; an absent
 * `knownPartIds` (a caller that does not scope its picks) skips the check.
 */
export function preflightAssemblyOperation<K extends AssemblyOperationId>(
  id: K,
  input: AssemblyOperationInputs[K],
  ctx: AssemblyOperationContext,
): AssemblyOperationPreflight | null {
  if (!ctx.doc) return null
  const def = ASSEMBLY_OPERATIONS[id] as AssemblyOperationDef<AssemblyOperationInputs[K]>
  if (id === 'add_part' || id === 'add_parts' || id === 'paste_parts') {
    const entries = id === 'add_part'
      ? [input as AssemblyOperationInputs['add_part']]
      : id === 'add_parts'
        ? [...(input as AssemblyOperationInputs['add_parts'])]
        : [...(input as AssemblyOperationInputs['paste_parts']).parts]
    for (const entry of entries) {
      const { docId } = entry
      // The cycle refusal comes first so a circular assembly reports why rather
      // than as an unknown id (the two answers can both be true).
      const cycle = cycleError(ctx, docId, false)
      if (cycle) throw cycle
      if (ctx.knownPartIds && !ctx.knownPartIds.has(docId) && !ctx.knownAssemblyIds?.has(docId)) {
        throw new Error('Part is not a live entry in this workspace')
      }
      if (entry.partId !== undefined) {
        if (typeof entry.partId !== 'string' || entry.partId === '') {
          throw new Error('A part reference needs a non-empty part id')
        }
        // An assembly document is one rigid placement and carries no part id.
        if (ctx.knownAssemblyIds?.has(docId)) {
          throw new Error('An assembly instance cannot carry a part id')
        }
      }
    }
  }
  // A rebind authors the same outward link add_part does, plus the one link that
  // would make the document point at itself. The cycle rule covers both.
  if (id === 'set_part_doc') {
    const { docId, partId } = input as AssemblyOperationInputs['set_part_doc']
    if (docId === '') {
      throw new Error('A part instance needs a non-empty part doc_id')
    }
    const cycle = cycleError(ctx, docId, true)
    if (cycle) throw cycle
    if (ctx.knownPartIds && !ctx.knownPartIds.has(docId) && !ctx.knownAssemblyIds?.has(docId)) {
      throw new Error('Part is not a live entry in this workspace')
    }
    if (partId !== undefined) {
      if (typeof partId !== 'string' || partId === '') {
        throw new Error('A part reference needs a non-empty part id')
      }
      if (ctx.knownAssemblyIds?.has(docId)) {
        throw new Error('An assembly instance cannot carry a part id')
      }
    }
  }
  const label = typeof def.label === 'function' ? def.label(ctx.doc, input) : def.label
  return { id, label, bake: def.bake, undo: def.undo, solve: def.solve }
}

// Execute an operation against a host. The preflight runs first; the engine
// applies the mutation and answers whether the document moved, so there is no
// second change decision here. The undo and solve cells decide which effect
// fires after that answer.
export function runAssemblyOperation<K extends AssemblyOperationId>(
  id: K,
  input: AssemblyOperationInputs[K],
  host: AssemblyOperationHost,
): void {
  const ctx = {
    transforms: host.transforms,
    moved: host.moved,
    knownPartIds: host.knownPartIds,
    knownAssemblyIds: host.knownAssemblyIds,
    references: host.references,
    nameOf: host.nameOf,
    assemblyDocId: host.assemblyDocId,
  }
  // The engine is the live document. Planning against it, not the page's mirror,
  // is what lets two operations in one handler compose and what keeps a value
  // no-op from spending a solve.
  const doc = host.liveDoc()
  const plan = preflightAssemblyOperation(id, input, { doc, ...ctx })
  if (!plan) return
  const mutation = buildAssemblyMutation(id, input, plan.label, {
    transforms: host.transforms,
    ...(host.moved !== undefined && { moved: host.moved }),
    doc,
  })
  const applied = plan.undo === 'one-shot'
    ? host.applyOneShot(plan.label, mutation)
    : host.applySession(plan.label, mutation)
  if (!applied) return
  if (plan.solve === 'solve') host.requestSolve()
  else if (plan.solve === 'defer') host.requestSolveOrDefer()
}
