// The section view's controls as their own card in the right column.
//
// This is viewer state, not a feature: everything it reads and writes lives in
// `stores/sectionStore.ts`, which is outside the document by design. There is
// no Mutation, no undo entry and no edit session, and Exit only turns the
// section off. That is also why the card has no OK/Cancel pair: there is
// nothing to commit or discard.
import { useMemo, useRef } from 'react'
import type { LengthUnit } from '@/types/cad'
import { BUILTIN_SECTION_PLANES } from '@/viewport/sectionPlane'
import type { BuiltinSectionPlaneId } from '@/viewport/sectionTypes'
import {
  SECTION_PICK_HINT,
  SECTION_PICK_UNAVAILABLE_NOTE,
  sectionCardVisible,
  useSectionStore,
} from '@/stores/sectionStore'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { queryLabel } from '@/utils/query/queryLabel'
import { evalExpr } from '@/kernel/evalExpr'
import { ExpressionInput } from '@/components/editors/widgets/ExpressionInput'
import { CardHeader } from '@/components/shared/CardHeader'
import { Icon } from '@/components/shared/Icon'
import { StatusMessage } from '@/components/shared/StatusMessage'
import { Switch } from '@/components/shared/Switch'
import { SegmentThumb, useSegmentThumb } from '@/components/shared/SegmentThumb'
import '@/components/layout/Glass.css'
import '@/components/Viewport/SectionPanel.css'
import sectionIcon from '@/assets/icons/feature-section.svg'
import cancelIcon from '@/assets/icons/dialog-cancel.svg'

export interface SectionPanelProps {
  // The part editor resolves a picked face or user plane; the assembly has no
  // planar-face registry for a section, so it shows the builtin planes only.
  allowPick?: boolean
  // The box displays and accepts the document's own unit. The assembly has no
  // unit, so it keeps the millimetre default.
  lengthUnit?: LengthUnit
}

const PLANE_LABELS = { front: 'Front', top: 'Top', right: 'Right' } as const

const DEG = Math.PI / 180

/** The store keeps radians; the box reads and writes degrees, one decimal. */
function tiltDegrees(radians: number): number {
  return Math.round((radians / DEG) * 10) / 10
}

interface SectionPlaneTrackProps {
  chosen: BuiltinSectionPlaneId | null
  picking: boolean
  pickedLabel: string | null
  allowPick: boolean
  onPick: (id: BuiltinSectionPlaneId) => void
  onTogglePick: () => void
}

// The track mounts only while the section is enabled, so its own hook sees the
// first layout instead of measuring nothing in the disabled card.
function SectionPlaneTrack({
  chosen, picking, pickedLabel, allowPick, onPick, onTogglePick,
}: SectionPlaneTrackProps) {
  const trackRef = useRef<HTMLDivElement>(null)
  const activeIndex = chosen === null ? -1 : BUILTIN_SECTION_PLANES.indexOf(chosen)
  // The pick button shares the track but is not a plane segment.
  useSegmentThumb(trackRef, activeIndex, '.feature-field-tab')
  return (
    <div
      ref={trackRef}
      className="segment-track feature-field-tabs section-panel-planes"
      role="group"
      aria-label="Section plane"
    >
      <SegmentThumb />
      {BUILTIN_SECTION_PLANES.map(id => {
        const active = chosen === id
        return (
          <button
            key={id}
            type="button"
            className={`segment-item feature-field-tab${active ? ' active' : ''}`}
            aria-pressed={active}
            onClick={() => onPick(id)}
          >
            {PLANE_LABELS[id]}
          </button>
        )
      })}
      {allowPick && (
        <button
          type="button"
          className="feature-field-select section-panel-pick"
          aria-pressed={picking}
          title={picking
            ? 'Cancel the viewport pick'
            : pickedLabel === null
              ? 'Pick a face or plane in the viewport'
              : 'Pick another face or plane'}
          onClick={onTogglePick}
        >
          {picking ? 'Cancel pick' : pickedLabel ?? 'Pick'}
        </button>
      )}
    </div>
  )
}

export function SectionPanel({ allowPick = true, lengthUnit = 'mm' }: SectionPanelProps) {
  const enabled = useSectionStore(s => s.enabled)
  const plane = useSectionStore(s => s.plane)
  const offset = useSectionStore(s => s.offset)
  const tilt = useSectionStore(s => s.tilt)
  const flipped = useSectionStore(s => s.flipped)
  const disabledReason = useSectionStore(s => s.disabledReason)
  const pickError = useSectionStore(s => s.pickError)
  const picking = useSectionStore(s => s.picking)
  const visible = useSectionStore(sectionCardVisible)
  const setEnabled = useSectionStore(s => s.setEnabled)
  const setPlane = useSectionStore(s => s.setPlane)
  const setOffset = useSectionStore(s => s.setOffset)
  const setTilt = useSectionStore(s => s.setTilt)
  const resetTilt = useSectionStore(s => s.resetTilt)
  const setFlipped = useSectionStore(s => s.setFlipped)
  const setPicking = useSectionStore(s => s.setPicking)
  const cancelPicking = useSectionStore(s => s.cancelPicking)

  // A picked face or plane is named the way the tree and pick chips name it.
  // A face query already carries its query syntax; a user plane's source is the
  // bare feature id, which the resolver expects as a ref. The body-pick
  // resolver is wrong here: it names the whole part of a face query.
  const partLabels = usePartEditorStore(s => s.partLabels)
  const features = usePartEditorStore(s => s.features)
  const pickedLabel = useMemo(() => {
    if (plane.kind !== 'query') return null
    const query = plane.query.startsWith('@') || plane.query.startsWith('?')
      ? plane.query
      : `@${plane.query}`
    return queryLabel(query, features, partLabels)
  }, [plane, features, partLabels])

  // A thumbnail capture never carries the editor's furniture, and an off
  // section with no reason has nothing to say. The assembly's column reads the
  // same predicate.
  if (!visible) return null

  const togglePick = () => {
    if (picking) {
      cancelPicking()
      return
    }
    // One viewport click cannot serve two armed picks. The section pick takes
    // priority in the dispatcher, so the feature field has to stand down.
    useSketchEditorStore.getState().setActivePickField(null)
    setPicking(true)
  }

  // The store holds a number; an expression is evaluated on the way in, and
  // ExpressionInput has already refused what it cannot evaluate.
  const commitOffset = (value: string | number | null) => {
    if (value === null) return
    setOffset(typeof value === 'number' ? value : evalExpr(value))
  }

  // The box is in degrees while the store (and the rings) count radians. The
  // store clamps the requested angle, so an over-steep typed tilt holds at the
  // same 85 degree limit the drag does.
  const commitTilt = (axis: 'pitch' | 'yaw') => (value: string | number | null) => {
    if (value === null) return
    const degrees = typeof value === 'number' ? value : evalExpr(value)
    setTilt({ ...tilt, [axis]: degrees * DEG })
  }

  // The rings live in the part viewport only; the assembly's section stays
  // builtin, offset and flip. Hiding the rows there keeps the two in step
  // rather than offering a control with nothing to draw it.
  const showTilt = allowPick

  return (
    <div className="glass-panel feature-edit-panel section-panel">
      <CardHeader
        icon={sectionIcon}
        title="Section"
        titleClassName="section-panel-title"
        actions={(
          <button
            type="button"
            className="feature-neutral-btn"
            title="Exit section view"
            aria-label="Exit section view"
            onClick={() => setEnabled(false)}
          >
            <Icon src={cancelIcon} />
          </button>
        )}
      />

      <div className="feature-edit-panel-body section-panel-body">
        {!enabled && disabledReason !== null && (
          <>
            <StatusMessage mark={{ level: 'error', message: disabledReason }} />
            <button
              type="button"
              className="section-panel-again"
              onClick={() => setEnabled(true)}
            >
              Turn on again
            </button>
          </>
        )}

        {enabled && (
          <>
            <div className="feature-field-row section-panel-plane-row">
              <span className="feature-field-label section-panel-plane-label">Plane</span>
              <SectionPlaneTrack
                chosen={plane.kind === 'builtin' ? plane.id : null}
                picking={picking}
                pickedLabel={pickedLabel}
                allowPick={allowPick}
                onPick={id => setPlane({ kind: 'builtin', id })}
                onTogglePick={togglePick}
              />
            </div>

            {!allowPick && (
              <div className="section-panel-note" role="status">{SECTION_PICK_UNAVAILABLE_NOTE}</div>
            )}
            {pickError !== null && (
              <StatusMessage mark={{ level: 'error', message: pickError }} />
            )}
            {picking && (
              <StatusMessage mark={{ level: 'warning', message: SECTION_PICK_HINT }} />
            )}

            <div className="feature-field-row">
              <span className="feature-field-label">Offset</span>
              <ExpressionInput
                value={offset}
                onChange={commitOffset}
                quantity="length"
                lengthUnit={lengthUnit}
                ariaLabel="Section offset"
              />
            </div>

            {showTilt && (
              <>
                <div className="feature-field-row">
                  <span className="feature-field-label">Pitch</span>
                  <ExpressionInput
                    value={tiltDegrees(tilt.pitch)}
                    onChange={commitTilt('pitch')}
                    quantity="angle"
                    ariaLabel="Section pitch"
                  />
                </div>
                <div className="feature-field-row">
                  <span className="feature-field-label">Yaw</span>
                  <ExpressionInput
                    value={tiltDegrees(tilt.yaw)}
                    onChange={commitTilt('yaw')}
                    quantity="angle"
                    ariaLabel="Section yaw"
                  />
                </div>
                <div className="feature-field-row">
                  <span className="feature-field-label">Tilt</span>
                  <button type="button" className="section-panel-again" onClick={resetTilt}>
                    Reset tilt
                  </button>
                </div>
              </>
            )}

            <div className="feature-field-row">
              <span className="feature-field-label">Reverse</span>
              <Switch
                label="Reverse direction"
                title="Keep the other half"
                checked={flipped}
                onChange={setFlipped}
              />
            </div>
          </>
        )}
      </div>
    </div>
  )
}
