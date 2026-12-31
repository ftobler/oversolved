import { useCallback, useEffect, useRef } from 'react'
import type { PartFeature } from '@/types/cad'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { failLoud } from '@/stores/stateInvariants'
import { isPickAllowed } from '@/utils/query/pickOrder'
import {
  identityWantKey,
  planPickIntake,
  type PickBatch,
  type WantKeyOf,
} from '@/utils/query/pickIntake'
import { mapGeometryPick, type GeometryPickKind } from '@/picking/relationHint'
import { usePartCreatorIndex } from '@/hooks/useRelationHint'
import { useToastSafe } from '@/contexts/ToastContext'

/** The form values a pick rule may read: field names to values. The hook only
 *  needs to hand this bag on, so it owns the shape instead of importing the
 *  editor widget's schema type across the logic/component boundary. */
type PickFormData = { [key: string]: unknown }

/**
 * Layer-2 pick-field consumer. A pick chip is a consumer of normal selection,
 * never a parallel click path: viewport clicks always `toggleNormalSelection`,
 * and this hook observes the result while its field is the single
 * store-owned `activePickField`.
 *
 * A chip holds IDENTITIES, not selection strings. The caller hands over the
 * field's `held` values and a `wantKeyOf` that maps a pick to the identity it
 * names: a part field wants the body a face, an edge or the whole part belongs
 * to, and every other field wants the stored form of the id (`IDENTITY`, or the
 * field's own transform). One arriving `normalSelection` batch is planned
 * against those held keys (`planPickIntake`, utils/query/pickIntake.ts): a click
 * whose identity is already held is the REMOVAL pick for that value, even when
 * it names the value through a different face or edge, while a lasso only adds
 * and skips what is already held. Each identity lands once, so a box over a
 * part's twelve faces is one part, and a box over several parts is one batch.
 *
 * The batch reaches the editor through `onPickBatch({ add, remove })`, which
 * dispatches it as one mutation group (one undo step). The older single-id
 * `onPick`/`onUnpick` pair stays for consumers with no identity model (the
 * plane editors and the bug report), which see the same plan reduced to its
 * first actions.
 *
 * `names: 'feature'` marks a field that holds feature rows: an arriving
 * viewport face or edge selection maps to the feature that made the primitive
 * (`mapGeometryPick`, through the relation hint's one creator index) before
 * the guards and intake plan, so a face click names its creator just as a tree
 * row click does, and a click on a face of an already-held feature is that
 * feature's removal pick. A primitive with no creator stays an unmapped
 * viewport id for the field rule to refuse.
 *
 * A refused pick never reaches the callbacks: both refusal guards run here,
 * inside the same plan, so a refused id is dropped from the batch like any other
 * refusal. Passing `features` enables the circular-dependency rule ("only
 * reference earlier features"); `validatePick` is the field's own rule,
 * returning the reason to refuse or null. A refusal keeps the field armed,
 * unlike an accepted pick, so the user can go straight for valid geometry. Its
 * reason is reported as one transient refusal toast per arriving batch (the
 * first reason) through `useToastSafe().reject`, never as text inside the edit
 * dialog; the toast stack dedupes an identical message. A rule that reads
 * sibling chips gets the whole arrival in that field's data key, so one mixed
 * lasso cannot pass as two same-family clicks.
 *
 * Re-clicking an already-picked element toggles it out of `normalSelection`
 * (the viewport click path is symmetric). A chip-owned id that has dropped out
 * of `normalSelection` is that toggle-off, so we call `onUnpick(selectionId)` (or
 * the batch's remove for its index) to let the editor dispatch the matching
 * remove mutation. Every consumer owes one of the two: the drop breaks the
 * "chipOwnedSelection subset of normalSelection" invariant until this hook
 * consumes it, so a consumer without a handler is a wiring bug and fails loud
 * rather than silently no-opping.
 *
 * A refusal consumes only the ids it refused (`dropFromNormalSelection`), never
 * the whole selection: clearing it also wiped the chip-owned mirror, leaving the
 * chip unlit until its values changed again (the backlog's "a refused pick wipes
 * the chip's highlight mirror").
 *
 * Returns `{ isPicking, toggle, activate }`: `toggle` activates this field
 * (clearing any other active field) or deactivates it if already active;
 * `activate` unconditionally arms this field, used after a chip is removed so
 * the user can immediately re-pick the value they just took out.
 */
export function usePickField(
  featureId: string,
  field: string,
  onPick: (selectionId: string) => void,
  opts?: {
    multi?: boolean
    onUnpick?: (selectionId: string) => void
    features?: readonly PartFeature[]
    validatePick?: (
      selectionId: string,
      features?: readonly PartFeature[],
      data?: PickFormData,
      featureId?: string,
      options?: { origin?: GeometryPickKind; sketchOnly?: boolean },
    ) => string | null
    // The form's current values. A rule that reads its sibling chips gets a
    // batch view of this field's key, so a lasso cannot split one mixed gesture
    // into two same-family picks.
    data?: PickFormData
    // The values the field holds, in chip order. Remove actions are indices into
    // this list; a field without it never plans a removal.
    held?: readonly string[]
    // How an arriving id (and a held value) maps to the identity the field
    // holds. Absent means the exact-string identity of the stored value.
    wantKeyOf?: WantKeyOf
    // Names a held value in an "already in" refusal (the chip's own label).
    labelOf?: (heldValue: string) => string
    // What the field names, carried onto the armed field so a consumer that
    // lists the document's parts knows the rows are pick targets, and a feature
    // field maps geometry picks to their creator feature.
    names?: 'body' | 'feature'
    // The whole arrival as one plan, for an editor that can dispatch a group.
    onPickBatch?: (batch: PickBatch) => void
  },
): { isPicking: boolean; toggle: () => void; activate: () => void } {
  const multi = opts?.multi ?? false
  const onUnpick = opts?.onUnpick
  const onPickBatch = opts?.onPickBatch
  const features = opts?.features
  const validatePick = opts?.validatePick
  const data = opts?.data
  const held = opts?.held
  const labelOf = opts?.labelOf
  const wantKeyOf = opts?.wantKeyOf
  const names = opts?.names
  const activePickField = useSketchEditorStore(s => s.activePickField)
  const normalSelection = useSketchEditorStore(s => s.normalSelection)
  const isPicking = activePickField?.featureId === featureId && activePickField?.field === field
  const creators = usePartCreatorIndex()
  const reject = useToastSafe().reject

  // An unmounting row (a hidden `showWhen` field, a closed dialog) or a row
  // whose feature/field changed must not leave a pick armed in the store. The
  // disarm is deferred one microtask so StrictMode's setup/cleanup/setup replay
  // cancels it: a fresh setup for the same owner replaces the ref object, while
  // a real unmount or another owner still clears the captured armed entry.
  const ownerRef = useRef<{ featureId: string; field: string } | null>(null)
  useEffect(() => {
    const owner = { featureId, field }
    ownerRef.current = owner
    return () => {
      const store = useSketchEditorStore.getState()
      const armed = store.activePickField
      if (armed?.featureId !== owner.featureId || armed.field !== owner.field) return
      queueMicrotask(() => {
        const latest = ownerRef.current
        if (latest !== owner
            && latest?.featureId === owner.featureId && latest.field === owner.field) return
        const current = useSketchEditorStore.getState()
        if (current.activePickField === armed) {
          current.disarmPickField(owner.featureId, owner.field)
        }
      })
    }
  }, [featureId, field])

  useEffect(() => {
    if (!isPicking) return
    const s = useSketchEditorStore.getState()
    const heldValues = held ?? []
    const keyOf = wantKeyOf ?? identityWantKey()

    // One arriving batch: a click is a batch of one, a lasso is the whole boxed
    // set. A single-pick field keeps its old rule and considers only the first
    // arriving id (the rest of a box is dropped).
    const arriving = [...s.normalSelection].filter(id => !s.chipOwnedSelection.has(id))
    if (arriving.length > 0) {
      const considered = multi ? arriving : arriving.slice(0, 1)
      // A feature field maps a held-for-by-geometry pick to its creator before
      // the guards, so build order, the source-kind rule and the want-key/toggle
      // plan all see the feature row the viewport click names. The origin rides
      // beside the mapped id for a rule that names the refused primitive.
      const origins = new Map<string, GeometryPickKind>()
      const batch = considered.map((raw) => {
        if (names !== 'feature') return raw
        const mapped = mapGeometryPick(raw, creators)
        if (mapped.origin !== null && !origins.has(mapped.id)) origins.set(mapped.id, mapped.origin)
        return mapped.id
      })
      // The rule sees the field's held chips PLUS the rest of this arrival. A
      // lasso is one gesture: without the batch view, a sketch area and a part
      // face landing together in an empty field would each look same-family.
      const batchData = { ...data, [field]: [...heldValues, ...batch] }
      // The two refusal guards ride into the plan as refusals of their own, so a
      // refused id is dropped from the batch like a wrong-identity pick.
      const guardedKeyOf: WantKeyOf = (id) => {
        const origin = origins.get(id)
        const ruleOptions = origin === undefined ? undefined : { origin }
        const fieldReason = validatePick
          ? validatePick(id, features, batchData, featureId, ruleOptions)
          : null
        if (fieldReason !== null) return { refused: fieldReason }
        if (features && !isPickAllowed(id, featureId, features)) {
          return { refused: 'can only reference earlier features' }
        }
        return keyOf(id)
      }
      const intake = planPickIntake(batch, heldValues, guardedKeyOf, { labelOf })
      const acted = intake.add.length > 0 || intake.remove.length > 0
      const reason = intake.refused[0]
      // A refusal is one transient toast for the arriving batch (the first
      // reason); it is dropped before the pick is accepted, so it never enters
      // the feature's status card.
      if (reason !== undefined) reject(`Pick refused: ${reason}`)

      if (acted) {
        if (onPickBatch) {
          onPickBatch({ add: intake.add, remove: intake.remove })
        } else {
          for (const id of intake.add) onPick(id)
          if (intake.remove.length > 0) {
            if (onUnpick) {
              for (const index of intake.remove) onUnpick(heldValues[index])
            } else {
              // The plan only removes against held values, and a consumer that
              // supplied those without a way to take one out is a wiring bug.
              failLoud(`[usePickField] '${featureId}:${field}' planned a removal but has no onUnpick or onPickBatch handler`)
            }
          }
        }
        // Both selection sets are emptied so the unstable callback identity
        // cannot re-fire this batch before the async re-solve updates `values`
        // and the chip's sync effect repopulates the survivors.
        s.clearNormalSelection()
        if (!multi) s.setActivePickField(null)
        return
      }

      // Nothing landed: consume only the ids this arrival examined, so the
      // chip's own highlight mirror survives a refusal. A single field still
      // throws away the rest of a box, as it always did.
      s.dropFromNormalSelection(arriving)
      return
    }

    // No new pick: a chip-owned id missing from normalSelection is a re-click
    // toggle-off, so remove it from the chip.
    for (const id of s.chipOwnedSelection) {
      if (s.normalSelection.has(id)) continue
      if (onPickBatch) {
        // The index is in the field's own value order, the same space the
        // widget's remove mutations use.
        const index = heldValues.indexOf(id)
        if (index < 0) {
          // A chip only mirrors the field's values, so this cannot happen; drop
          // the stranded mirror rather than leave the invariant broken.
          s.clearNormalSelection()
          return
        }
        onPickBatch({ add: [], remove: [index] })
      } else if (onUnpick) {
        onUnpick(id)
      } else {
        // The drop is a transient invariant violation that only this hook can
        // consume. A consumer without a handler leaves it stranded, so drop
        // the mirror ourselves and then report the missing wiring. Order
        // matters: failLoud throws in test mode, so reporting first would skip
        // the recovery exactly where the leftover orphan bleeds into the next
        // assertion. The chip re-syncs from its unchanged values on the next
        // render, making this a visible no-op rather than corrupt state.
        s.clearNormalSelection()
        failLoud(`[usePickField] '${featureId}:${field}' dropped chip-owned '${id}' but has no onUnpick handler`)
        return
      }
      // Mirror the batch path: empty both selection sets so the unstable
      // callback identity can't re-fire this remove before the async re-solve
      // updates `values` and the chip's sync effect repopulates the survivors.
      s.clearNormalSelection()
      return
    }
  }, [normalSelection, isPicking, onPick, onUnpick, multi, features, featureId, field, validatePick, onPickBatch, held, wantKeyOf, labelOf, data, names, creators, reject])

  const toggle = useCallback(() => {
    const s = useSketchEditorStore.getState()
    const cur = s.activePickField
    if (cur?.featureId === featureId && cur?.field === field) {
      s.setActivePickField(null)
    } else {
      s.setActivePickField({ featureId, field, multi, names })
    }
  }, [featureId, field, multi, names])

  // Unconditional arming, unlike `toggle`: idempotent when this field is already
  // the active one (setActivePickField re-arms the same entry), so a caller can
  // fire it after a remove without worrying about whether the field was active.
  const activate = useCallback(() => {
    useSketchEditorStore.getState().setActivePickField({ featureId, field, multi, names })
  }, [featureId, field, multi, names])

  return { isPicking, toggle, activate }
}
