// The section view's controls as their own card in the right column.
//
// This is viewer state, not a feature: everything it reads and writes lives in
// `stores/sectionStore.ts`, which is outside the document by design. There is
// no Mutation, no undo entry and no edit session. So the green tick commits
// nothing: it puts the card, the arrow and the rings away and leaves the cut to
// work inside, until the corner button (`SectionCornerButton`) brings them back.
// The X turns the section off; it is no Cancel and restores no older position.
import { useRef, type ReactNode } from 'react'
import type { LengthUnit } from '@/types/cad'
import { BUILTIN_SECTION_PLANES } from '@/viewport/sectionPlane'
import type { BuiltinSectionPlaneId } from '@/viewport/sectionTypes'
import { sectionCardVisible, useSectionStore } from '@/stores/sectionStore'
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
import okIcon from '@/assets/icons/dialog-ok.svg'
import cancelIcon from '@/assets/icons/dialog-cancel.svg'
import reverseIcon from '@/assets/icons/direction-reverse.svg'
import resetAngleIcon from '@/assets/icons/angle-reset.svg'

export interface SectionPanelProps {
  // The editor's own "Face or plane" chip. Everything else on the card is the
  // same in both editors; only what a click resolves to differs.
  pick: ReactNode
  // The box displays and accepts the document's own unit. The assembly has no
  // unit, so it keeps the millimetre default.
  lengthUnit?: LengthUnit
}

const PLANE_LABELS = { front: 'Front', top: 'Top', right: 'Right' } as const

const TICK_TIP = 'Keep the section and hide its controls'

const DEG = Math.PI / 180

/** The store keeps radians; the box reads and writes degrees, one decimal. */
function tiltDegrees(radians: number): number {
  return Math.round((radians / DEG) * 10) / 10
}

interface SectionPlaneTrackProps {
  // Null while a picked face or plane holds the section: no segment is lit.
  chosen: BuiltinSectionPlaneId | null
  onPick: (id: BuiltinSectionPlaneId) => void
}

// The track mounts only while the section is enabled, so its own hook sees the
// first layout instead of measuring nothing in the disabled card.
function SectionPlaneTrack({ chosen, onPick }: SectionPlaneTrackProps) {
  const trackRef = useRef<HTMLDivElement>(null)
  useSegmentThumb(trackRef, chosen === null ? -1 : BUILTIN_SECTION_PLANES.indexOf(chosen))
  return (
    <div
      ref={trackRef}
      className="segment-track feature-field-tabs feature-field-tabs--value"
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
    </div>
  )
}

interface ResetAngleButtonProps {
  label: string
  angle: number
  onReset: () => void
}

// Disabled at 0 rather than hidden, so the unit beside it does not jump.
function ResetAngleButton({ label, angle, onReset }: ResetAngleButtonProps) {
  return (
    <button
      type="button"
      className="field-action-btn"
      aria-label={label}
      title={label}
      disabled={angle === 0}
      onClick={onReset}
    >
      <Icon src={resetAngleIcon} />
    </button>
  )
}

export function SectionPanel({ pick, lengthUnit = 'mm' }: SectionPanelProps) {
  const enabled = useSectionStore(s => s.enabled)
  const plane = useSectionStore(s => s.plane)
  const offset = useSectionStore(s => s.offset)
  const tilt = useSectionStore(s => s.tilt)
  const flipped = useSectionStore(s => s.flipped)
  const disabledReason = useSectionStore(s => s.disabledReason)
  const visible = useSectionStore(sectionCardVisible)
  const setEnabled = useSectionStore(s => s.setEnabled)
  const closeControls = useSectionStore(s => s.closeControls)
  const setPlane = useSectionStore(s => s.setPlane)
  const setOffset = useSectionStore(s => s.setOffset)
  const setTilt = useSectionStore(s => s.setTilt)
  const setFlipped = useSectionStore(s => s.setFlipped)
  const toggleFlipped = useSectionStore(s => s.toggleFlipped)

  // An off section with no reason has nothing to say. The assembly's column
  // reads the same predicate.
  if (!visible) return null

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

  return (
    <div className="glass-panel feature-edit-panel section-panel">
      <CardHeader
        icon={sectionIcon}
        title="Section"
        titleClassName="section-panel-title"
        actions={(
          <>
            {/* A section that turned itself off has no cut left to keep. */}
            {enabled && (
              <button
                type="button"
                className="feature-ok-btn"
                title={TICK_TIP}
                aria-label={TICK_TIP}
                onClick={closeControls}
              >
                <Icon src={okIcon} />
              </button>
            )}
            {/* Beside the tick the X throws the cut away, so it is the red half of
                the commit pair; alone there is nothing left to lose. */}
            <button
              type="button"
              className={enabled ? 'feature-cancel-btn' : 'feature-neutral-btn'}
              title="Exit section view"
              aria-label="Exit section view"
              onClick={() => setEnabled(false)}
            >
              <Icon src={cancelIcon} />
            </button>
          </>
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
                onPick={id => setPlane({ kind: 'builtin', id })}
              />
            </div>

            {/* Stacked like every pick field: a face name is wider than the
                value column. */}
            <div className="feature-field-row feature-field-row--stacked">
              <span className="feature-field-label">Face or plane</span>
              {pick}
            </div>

            <div className="feature-field-row">
              <span className="feature-field-label">Offset</span>
              <ExpressionInput
                value={offset}
                onChange={commitOffset}
                quantity="length"
                lengthUnit={lengthUnit}
                ariaLabel="Section offset"
                // A shortcut to the Reverse switch below: it swaps the kept
                // half and leaves the plane and the offset's sign alone.
                action={(
                  <button
                    type="button"
                    className="field-action-btn"
                    aria-label="Reverse direction"
                    aria-pressed={flipped}
                    title="Reverse direction"
                    onClick={toggleFlipped}
                  >
                    <Icon src={reverseIcon} />
                  </button>
                )}
              />
            </div>

            <div className="feature-field-row">
              <span className="feature-field-label">Pitch</span>
              <ExpressionInput
                value={tiltDegrees(tilt.pitch)}
                onChange={commitTilt('pitch')}
                quantity="angle"
                ariaLabel="Section pitch"
                action={(
                  <ResetAngleButton
                    label="Reset pitch"
                    angle={tilt.pitch}
                    onReset={() => setTilt({ ...tilt, pitch: 0 })}
                  />
                )}
              />
            </div>
            <div className="feature-field-row">
              <span className="feature-field-label">Yaw</span>
              <ExpressionInput
                value={tiltDegrees(tilt.yaw)}
                onChange={commitTilt('yaw')}
                quantity="angle"
                ariaLabel="Section yaw"
                action={(
                  <ResetAngleButton
                    label="Reset yaw"
                    angle={tilt.yaw}
                    onReset={() => setTilt({ ...tilt, yaw: 0 })}
                  />
                )}
              />
            </div>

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
