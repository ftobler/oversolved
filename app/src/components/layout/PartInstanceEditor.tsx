// The part-instance authoring body. Rendered in the assembly editor's right edit
// card (AssemblyEditPanel), inside its `.feature-edit-panel-body`; the tree row
// keeps the pink `.editing` highlight and its own OK/Cancel pair and grows no
// form, so this component owns only the fields, mirroring the mate editor and
// the part editor's feature editors.
//
// Presentational: the fixed flag, position and rotation edits leave through
// callbacks, so the logic (assemblyMutations.ts) stays viewport-free and
// unit-tested. The Part field is a button into the editor's one picker: this
// card never keeps a second document list that could disagree with it, and the
// picked doc reaches set_part_doc through the page's command funnel.
//
// The rotation row is the ONLY orientation control a fixed part has: the
// triad gizmo is refused for a `fixed` instance (isManipulable,
// partManipulation.ts), so a part fixed at the wrong angle would otherwise
// be stuck there forever, with the whole assembly mated onto a frame nobody can
// aim. Degrees, extrinsic XYZ (quatFromEulerXyz), matching the mate editor's
// angle unit.

import { useState } from 'react'
import type { PartInstance, Transform3D } from '@/types/cad'
import { rotationFromTransform, type EulerDeg } from '@/utils/assemblyMutations'
import type { DocumentKind } from '@/utils/documentKindIcons'
import { replaceDocumentLabel } from '@/utils/replaceDocumentItem'
import { MISSING_PART_LABEL } from '@/utils/instanceLabel'
import { VectorFieldRows } from '@/components/shared/VectorFieldRows'
import { Switch } from '@/components/shared/Switch'

interface PartInstanceEditorProps {
  instance: PartInstance
  // The pose the viewport draws (the settled solved transform). The stored
  // `instance.transform` is only the placement seed, which mates can have
  // pulled away from; a position/rotation commit must re-emit the other axes
  // from what is on screen, not from the seed, or it writes the seed back over
  // the bake. Optional so a pure-seed caller (a test, a future inline use) still
  // works.
  pose?: Transform3D
  // The bound document's workspace name. Absent reads as "Missing part".
  partName?: string
  // What the bound document is, for the Part button's tip. Absent reads as a part.
  docKind?: DocumentKind
  // The doc_id names no live document. The card says so plainly; the picker is
  // its only repair.
  partMissing?: boolean
  // Open the editor's shared picker in rebind mode. Absent means this caller
  // edits only the placement (a test, a future inline use).
  onOpenRepick?: () => void
  onSetFixed: (fixed: boolean) => void
  onSetPosition: (pos: { tx: number; ty: number; tz: number }) => void
  onSetRotation: (euler: EulerDeg) => void
}

type Axis = 'tx' | 'ty' | 'tz'
const AXES: readonly Axis[] = ['tx', 'ty', 'tz']
// Bare axis letters, one row each: the vector's caption already names the
// group, and the extra R on rotation only ate width.
const VECTOR_AXES = ['X', 'Y', 'Z'] as const

type RotAxis = 'rx' | 'ry' | 'rz'
const ROT_AXES: readonly RotAxis[] = ['rx', 'ry', 'rz']

/** Degrees are round-tripped through a quaternion, so 90 can come back 89.999...
 *  3 decimals is far below anything visible and keeps the boxes readable. The
 *  addition folds a rounded -0 back onto plain 0. */
function round3(v: number): number {
  return Math.round(v * 1000) / 1000 + 0
}

function shownRotation(t: Transform3D): EulerDeg {
  const r = rotationFromTransform(t)
  return { rx: round3(r.rx), ry: round3(r.ry), rz: round3(r.rz) }
}

export function PartInstanceEditor({
  instance, pose, partName, docKind, partMissing = false, onOpenRepick, onSetFixed, onSetPosition, onSetRotation,
}: PartInstanceEditorProps) {
  // The drawn pose is the basis, not the seed: the seed can sit where the part
  // was placed while the viewport draws it pulled onto its mates.
  const t = pose ?? instance.transform
  // The numbers the boxes hold, not the transform directly: the page freezes
  // `pose` when the card opens, so an edit never comes back through it, and the
  // other axes of a commit must be the ones on screen. Resynced when a different
  // instance is selected or its transform changes from elsewhere, inline during
  // render rather than in an effect.
  const [position, setPosition] = useState({ tx: t.tx, ty: t.ty, tz: t.tz })
  const [syncedFor, setSyncedFor] = useState({
    handle: instance.handle, tx: t.tx, ty: t.ty, tz: t.tz,
  })
  if (syncedFor.handle !== instance.handle || syncedFor.tx !== t.tx || syncedFor.ty !== t.ty || syncedFor.tz !== t.tz) {
    setSyncedFor({ handle: instance.handle, tx: t.tx, ty: t.ty, tz: t.tz })
    setPosition({ tx: t.tx, ty: t.ty, tz: t.tz })
  }

  const commitAxis = (axis: Axis, value: number) => {
    const next = { ...position, [axis]: value }
    setPosition(next)
    onSetPosition(next)
  }

  // Rotation holds its numbers the same way, but keys the resync on the
  // QUATERNION rather than on the degrees, because degrees are derived: the
  // stored quaternion is the only thing that says whether the orientation
  // actually changed. `rotSyncedFor` holds the quaternion last OBSERVED from
  // props -- not one predicted from our own commit. Predicting is what breaks
  // when the parent stores something other than the exact quaternion sent
  // (a rejected edit, a bake, a clamp): the boxes would silently snap back to a
  // number the user never typed.
  const [rotation, setRotation] = useState<EulerDeg>(() => shownRotation(t))
  const [rotSyncedFor, setRotSyncedFor] = useState({
    handle: instance.handle, qx: t.qx, qy: t.qy, qz: t.qz, qw: t.qw,
  })
  if (
    rotSyncedFor.handle !== instance.handle ||
    rotSyncedFor.qx !== t.qx || rotSyncedFor.qy !== t.qy ||
    rotSyncedFor.qz !== t.qz || rotSyncedFor.qw !== t.qw
  ) {
    setRotSyncedFor({ handle: instance.handle, qx: t.qx, qy: t.qy, qz: t.qz, qw: t.qw })
    setRotation(shownRotation(t))
  }

  const commitRot = (axis: RotAxis, value: number) => {
    // The other two axes come from what is SHOWN, not from the stored
    // quaternion: at gimbal lock the readback is a different (equivalent)
    // triple, and feeding it back would rewrite angles the user did not touch.
    const next = { ...rotation, [axis]: value }
    setRotation(next)
    onSetRotation(next)
  }

  const partLabel = partMissing ? MISSING_PART_LABEL : (partName || MISSING_PART_LABEL)
  return (
    // Clicks inside the editor must not bubble to the row's select handler.
    <div className="instance-editor" onClick={e => e.stopPropagation()}>
      {onOpenRepick && (
        <>
          <div className="feature-field-row">
            <span className="feature-field-label instance-label--wide">Part</span>
            {/* The chip is a door into the editor's one picker, not a second
                list: a missing document still reads plainly but only a pick
                writes. Its accessible name carries the binding, not a static
                field label. */}
            <button
              type="button"
              className={`feature-field-select instance-part-chip${partMissing ? ' missing' : ''}`}
              aria-label={`Part document: ${partLabel}`}
              title={partMissing ? 'Pick a part to replace the missing document' : replaceDocumentLabel(docKind)}
              onClick={onOpenRepick}
            >
              {partLabel}
            </button>
          </div>
          {partMissing && (
            <p className="instance-part-missing" role="status">
              This part is missing. Pick a part to replace it.
            </p>
          )}
        </>
      )}
      <label className="feature-field-row">
        <span className="feature-field-label instance-label--wide">Fixed</span>
        <Switch label="Fixed" checked={!!instance.fixed} onChange={onSetFixed} />
      </label>
      {/* A placement always has a number per axis, so an emptied box writes
          nothing and shows the last one again when it is left. */}
      <VectorFieldRows
        key={`position:${instance.handle}`}
        label="Position"
        axes={VECTOR_AXES}
        values={AXES.map(axis => String(position[axis]))}
        quantity="length"
        ariaPrefix="Position"
        onChange={(i, raw) => { if (raw !== '') commitAxis(AXES[i], Number(raw)) }}
        onStep={(i, next) => commitAxis(AXES[i], next)}
      />
      <VectorFieldRows
        key={`rotation:${instance.handle}`}
        label="Rotation"
        axes={VECTOR_AXES}
        values={ROT_AXES.map(axis => String(rotation[axis]))}
        quantity="angle"
        ariaPrefix="Rotation"
        onChange={(i, raw) => { if (raw !== '') commitRot(ROT_AXES[i], Number(raw)) }}
        onStep={(i, next) => commitRot(ROT_AXES[i], next)}
      />
    </div>
  )
}
