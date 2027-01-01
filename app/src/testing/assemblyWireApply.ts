// Test-only application of one assembly wire mutation to a plain document.
//
// Production runs these in Rust (`part-core::mutations::assembly`); a store or
// viewport test mounts only the TypeScript half and has no engine open. This
// helper keeps those fakes honest by applying the same wire payload through the
// existing pure functions, including the bake-then-apply order and the rule
// that a value no-op discards the bake.

import type { AssemblyDoc, Transform3D } from '@/types/cad'
import {
  appendMate,
  appendPartInstance,
  assemblyDocEquals,
  bakeSolvedTransforms,
  clearMateRef,
  duplicateInstance,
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
  updateMate,
  type MateParamPatch,
} from '@/utils/assemblyMutations'
import type { AssemblyMutationWire } from '@/utils/assemblyMutationWire'
import { normalizeViewOption, viewBlockOf, viewOf } from '@/utils/viewOptions'

function movedSet(moved: string[] | undefined): ReadonlySet<string> | undefined {
  return moved === undefined ? undefined : new Set(moved)
}

function patchOf(patch: import('@/utils/assemblyMutationWire').MatePatchWire): MateParamPatch {
  const next: MateParamPatch = {}
  if ('flip' in patch) next.flip = patch.flip ?? undefined
  if ('ratio' in patch) next.ratio = patch.ratio ?? undefined
  if ('offset' in patch) next.offset = patch.offset ?? undefined
  if ('radius' in patch) next.radius = patch.radius ?? undefined
  if ('angle' in patch) next.angle = patch.angle ?? undefined
  if ('limit_min' in patch) next.limit_min = patch.limit_min ?? undefined
  if ('limit_max' in patch) next.limit_max = patch.limit_max ?? undefined
  return next
}

function baked(
  doc: AssemblyDoc,
  transforms: Record<string, Transform3D>,
  moved: string[] | undefined,
  apply: (baked: AssemblyDoc) => AssemblyDoc,
): AssemblyDoc {
  const bakedDoc = bakeSolvedTransforms(doc, transforms, movedSet(moved))
  const next = apply(bakedDoc)
  // A value no-op discards the bake, exactly as the Rust reducer does.
  return assemblyDocEquals(bakedDoc, next) ? doc : next
}

/** Apply one wire mutation to a plain document. */
export function applyAssemblyWire(doc: AssemblyDoc, mutation: AssemblyMutationWire): AssemblyDoc {
  switch (mutation.type) {
    case 'add_part':
      return baked(doc, mutation.transforms ?? {}, mutation.moved, next => appendPartInstance(
        next, mutation.docId, mutation.docRev, {
          ...(mutation.partId !== undefined && { partId: mutation.partId }),
          ...(mutation.handle !== undefined && { handle: mutation.handle }),
          ...(mutation.featureId !== undefined && { featureId: mutation.featureId }),
          ...(mutation.transform !== undefined && { transform: mutation.transform }),
          ...(mutation.fixed !== undefined && { fixed: mutation.fixed }),
        },
      ))
    case 'add_parts':
      return baked(doc, mutation.transforms ?? {}, mutation.moved, next => mutation.parts.reduce(
        (current, part) => appendPartInstance(current, part.docId, part.docRev, {
          ...(part.partId !== undefined && { partId: part.partId }),
          ...(part.handle !== undefined && { handle: part.handle }),
          ...(part.featureId !== undefined && { featureId: part.featureId }),
          ...(part.transform !== undefined && { transform: part.transform }),
          ...(part.fixed !== undefined && { fixed: part.fixed }),
        }),
        next,
      ))
    case 'paste_parts':
      return baked(doc, mutation.transforms ?? {}, mutation.moved, next => pasteParts(
        next, mutation.parts, mutation.mates,
      ))
    case 'duplicate_part':
      return baked(doc, mutation.transforms ?? {}, mutation.moved, next => duplicateInstance(
        next, mutation.handle, {
          ...(mutation.newHandle !== undefined && { handle: mutation.newHandle }),
          ...(mutation.featureId !== undefined && { featureId: mutation.featureId }),
        },
      ))
    case 'delete_part':
      return baked(doc, mutation.transforms ?? {}, mutation.moved, next => removeInstance(next, mutation.handle))
    case 'set_part_visible':
      return setInstanceVisible(doc, mutation.handle, mutation.visible)
    case 'set_builtin_visible':
      return setBuiltinVisible(doc, mutation.id, mutation.visible)
    case 'set_part_fixed':
    case 'set_part_fixed_oneshot':
      return baked(doc, mutation.transforms ?? {}, mutation.moved, next => setInstanceFixedFromSolved(
        next, mutation.handle, mutation.fixed, mutation.transforms ?? {}, movedSet(mutation.moved),
      ))
    case 'set_part_position':
      return baked(doc, mutation.transforms ?? {}, mutation.moved, next => (
        setInstancePosition(next, mutation.handle, mutation.pos)
      ))
    case 'set_part_rotation':
      return baked(doc, mutation.transforms ?? {}, mutation.moved, next => (
        setInstanceRotation(next, mutation.handle, mutation.euler)
      ))
    case 'align_part':
      return baked(doc, mutation.transforms ?? {}, mutation.moved, next => (
        setInstanceAligned(next, mutation.handle, mutation.euler)
      ))
    case 'set_part_doc':
      return baked(doc, mutation.transforms ?? {}, mutation.moved, next => (
        setInstancePartDoc(next, mutation.handle, mutation.docId, mutation.partId)
      ))
    case 'set_part_transform':
      return baked(doc, mutation.transforms ?? {}, mutation.moved, next => (
        setInstanceTransform(next, mutation.handle, mutation.transform)
      ))
    case 'add_mate':
      return appendMate(doc, mutation.kind, mutation.id, {
        ...(mutation.label !== undefined && { label: mutation.label }),
        ...(mutation.ref_a !== undefined && { ref_a: mutation.ref_a }),
        ...(mutation.ref_b !== undefined && { ref_b: mutation.ref_b }),
        ...(mutation.patch !== undefined && { patch: patchOf(mutation.patch) }),
      })
    case 'set_mate_ref': {
      const withRef = setMateRef(doc, mutation.id, mutation.field, mutation.ref)
      const withParams = mutation.patch ? updateMate(withRef, mutation.id, patchOf(mutation.patch)) : withRef
      return mutation.snap
        ? setInstanceTransform(withParams, mutation.snap.handle, mutation.snap.transform)
        : withParams
    }
    case 'clear_mate_ref':
      return clearMateRef(doc, mutation.id, mutation.field)
    case 'delete_mate':
      return removeMate(doc, mutation.id)
    case 'update_mate':
      return updateMate(doc, mutation.id, patchOf(mutation.patch))
    case 'reorder_part':
      return moveInstance(doc, mutation.movingHandle, mutation.beforeHandle)
    case 'reorder_mate':
      return moveMate(doc, mutation.movingId, mutation.beforeId)
    case 'rename_mate':
      return setMateLabel(doc, mutation.id, mutation.label)
    case 'set_view_option': {
      // The TS twin of the one viewer-option write, for the parity fixtures.
      const view = normalizeViewOption(viewOf(doc), mutation.key, mutation.value)
      const block = viewBlockOf(view)
      const next = { ...doc }
      if (Object.keys(block).length === 0) delete next.view
      else next.view = block
      return next
    }
  }
}
