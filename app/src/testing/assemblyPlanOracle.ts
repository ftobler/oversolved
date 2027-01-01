// The TypeScript reducer oracle for the assembly operations.
//
// Production sends `AssemblyMutation` payloads to Rust; this module keeps the
// old pure functions available to tests as the parity oracle. It bakes and
// applies the same operation and reports the document and the `changed` flag
// the tests pin, but no product path calls it.

import type { AssemblyDoc, Transform3D } from '@/types/cad'
import type { AssemblyUndoLabel } from '@/utils/core/assemblyUndoLabels'
import {
  preflightAssemblyOperation,
  type AddPartInput,
  type AssemblyOperationContext,
  type AssemblyOperationId,
  type AssemblyOperationInputs,
  type AssemblySolvePolicy,
  type AssemblyUndoPolicy,
} from '@/utils/assemblyOperations'
import {
  appendMate,
  appendPartInstance,
  assemblyDocEquals,
  bakeSolvedTransforms,
  clearMateRef,
  duplicateInstance,
  findInstance,
  IDENTITY_TRANSFORM,
  moveInstance,
  moveMate,
  pasteParts,
  removeInstance,
  removeMate,
  setBuiltinVisible,
  setInstanceAligned,
  setInstanceFixedFromSolved,
  setInstancePartDoc,
  setInstancePosition,
  setInstanceRotation,
  setInstanceTransform,
  setInstanceVisible,
  setMateLabel,
  setMateRef,
  snappedAlignRotation,
  updateMate,
} from '@/utils/assemblyMutations'

export interface AssemblyOperationPlan {
  id: AssemblyOperationId
  label: AssemblyUndoLabel
  // Baked if the cell says so, then mutated.
  doc: AssemblyDoc
  changed: boolean
  undo: AssemblyUndoPolicy
  solve: AssemblySolvePolicy
}

type Applier = (
  doc: AssemblyDoc,
  input: never,
  transforms: Record<string, Transform3D>,
  moved: ReadonlySet<string> | undefined,
) => AssemblyDoc

function addPart(doc: AssemblyDoc, part: AddPartInput): AssemblyDoc {
  return appendPartInstance(doc, part.docId, part.docRev, {
    ...(part.partId !== undefined && { partId: part.partId }),
    ...(part.handle !== undefined && { handle: part.handle }),
    ...(part.featureId !== undefined && { featureId: part.featureId }),
    ...(part.transform !== undefined && { transform: part.transform }),
    ...(part.fixed !== undefined && { fixed: part.fixed }),
  })
}

const APPLY: { readonly [K in AssemblyOperationId]: Applier } = {
  add_part: (doc, input: AddPartInput) => addPart(doc, input),
  add_parts: (doc, parts: readonly AddPartInput[]) => parts.reduce(addPart, doc),
  paste_parts: (doc, input: AssemblyOperationInputs['paste_parts']) => pasteParts(doc, input.parts, input.mates),
  duplicate_part: (doc, input: string | { handle: string; newHandle?: string; featureId?: string }) => (
    typeof input === 'string'
      ? duplicateInstance(doc, input)
      : duplicateInstance(doc, input.handle, {
        ...(input.newHandle !== undefined && { handle: input.newHandle }),
        ...(input.featureId !== undefined && { featureId: input.featureId }),
      })
  ),
  align_part: (doc, input: AssemblyOperationInputs['align_part'], transforms) => {
    const pose = transforms[input.handle] ?? findInstance(doc, input.handle)?.transform ?? IDENTITY_TRANSFORM
    return setInstanceAligned(doc, input.handle, snappedAlignRotation(pose))
  },
  delete_part: (doc, handle: string) => removeInstance(doc, handle),
  set_part_visible: (doc, input: AssemblyOperationInputs['set_part_visible']) => (
    setInstanceVisible(doc, input.handle, input.visible)
  ),
  set_builtin_visible: (doc, input: AssemblyOperationInputs['set_builtin_visible']) => (
    setBuiltinVisible(doc, input.id, input.visible)
  ),
  set_part_fixed: (doc, input: AssemblyOperationInputs['set_part_fixed'], transforms, moved) => (
    setInstanceFixedFromSolved(doc, input.handle, input.fixed, transforms, moved)
  ),
  set_part_fixed_oneshot: (doc, input: AssemblyOperationInputs['set_part_fixed_oneshot'], transforms, moved) => (
    setInstanceFixedFromSolved(doc, input.handle, input.fixed, transforms, moved)
  ),
  set_part_position: (doc, input: AssemblyOperationInputs['set_part_position']) => (
    setInstancePosition(doc, input.handle, input.pos)
  ),
  set_part_rotation: (doc, input: AssemblyOperationInputs['set_part_rotation']) => (
    setInstanceRotation(doc, input.handle, input.euler)
  ),
  set_part_doc: (doc, input: AssemblyOperationInputs['set_part_doc']) => (
    setInstancePartDoc(doc, input.handle, input.docId, input.partId)
  ),
  add_mate: (doc, input: AssemblyOperationInputs['add_mate']) => appendMate(doc, input.kind, input.id, {
    ...(input.label !== undefined && { label: input.label }),
    ...(input.ref_a !== undefined && { ref_a: input.ref_a }),
    ...(input.ref_b !== undefined && { ref_b: input.ref_b }),
    ...(input.patch !== undefined && { patch: input.patch }),
  }),
  set_mate_ref: (doc, input: AssemblyOperationInputs['set_mate_ref']) => {
    const withRef = setMateRef(doc, input.id, input.field, input.ref)
    const withParams = input.patch ? updateMate(withRef, input.id, input.patch) : withRef
    return input.snap
      ? setInstanceTransform(withParams, input.snap.handle, input.snap.transform)
      : withParams
  },
  clear_mate_ref: (doc, input: AssemblyOperationInputs['clear_mate_ref']) => (
    clearMateRef(doc, input.id, input.field)
  ),
  delete_mate: (doc, id: string) => removeMate(doc, id),
  update_mate: (doc, input: AssemblyOperationInputs['update_mate']) => updateMate(doc, input.id, input.patch),
  reorder_part: (doc, input: AssemblyOperationInputs['reorder_part']) => (
    moveInstance(doc, input.movingHandle, input.beforeHandle)
  ),
  reorder_mate: (doc, input: AssemblyOperationInputs['reorder_mate']) => (
    moveMate(doc, input.movingId, input.beforeId)
  ),
  rename_mate: (doc, input: AssemblyOperationInputs['rename_mate']) => (
    setMateLabel(doc, input.id, input.label)
  ),
}

/**
 * Apply one operation with the TypeScript reducers and report the plan the old
 * production path produced: the guard outcome, the doc-resolved label and the
 * baked-then-applied document. Tests use this as the oracle; no product path
 * calls it.
 */
export function planAssemblyOperation<K extends AssemblyOperationId>(
  id: K,
  input: AssemblyOperationInputs[K],
  ctx: AssemblyOperationContext,
): AssemblyOperationPlan | null {
  const pre = preflightAssemblyOperation(id, input, ctx)
  if (!pre || !ctx.doc) return null
  const baked = pre.bake ? bakeSolvedTransforms(ctx.doc, ctx.transforms, ctx.moved) : ctx.doc
  const doc = APPLY[id](baked, input as never, ctx.transforms, ctx.moved)
  // Measure the change against the BAKED doc, not the pre-op one: a bake:true
  // operation whose value is already what it sets only differs in the seeds, so
  // comparing against `pre` would push an undo step whose whole diff is the
  // bake. Undoing that restores the stale seeds the bake was meant to refresh.
  const changed = !(doc === baked || assemblyDocEquals(baked, doc))
  return { id, label: pre.label, doc, changed, undo: pre.undo, solve: pre.solve }
}
