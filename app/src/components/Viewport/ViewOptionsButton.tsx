// The viewport's viewer options, behind one eye button in the bottom-right HUD
// stack. Position chosen with the user: "bottom right corner ... single eye
// icon with dropdown", beside the orientation cube rather than in the header
// (app and document actions) or the toolbar (authoring).
//
// The eye never toggles anything itself; it only opens this card. That keeps
// one meaning for the eye across the app: the feature tree's eye says what is
// SHOWN, and so does this one, opening the rows that decide it.
//
// Three kinds of row, deliberately unlike each other (the card groups the last
// kind under the View, Camera, Section and Debug headings):
//   Document - the part's length unit. A segmented row that dispatches the
//              page's set_length_unit mutation, so it records one undo entry
//              and undo restores the previous unit. Hidden where the page has
//              no document, which is also why the assembly never shows it.
//   Show     - document visibility. Rows dispatch through the part page, so they
//              record undo and agree with the keyboard toggles.
//   Viewer   - browser preferences. No undo, no document write. Shading and
//              Edges are the drawn layers, Brightness is the global exposure,
//              Zebra and Curvature replace the body material, Camera decides
//              whether an orbit turns about the cursor point, and Debug holds
//              the ID-buffer overlay and the shader compile probe.
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import iconEyeIcon from '@/assets/icons/icon-eye.svg'
import {
  useViewOptionsStore,
} from '@/stores/viewOptionsStore'
import { useSectionStore } from '@/stores/sectionStore'
import { GizmoCornerButton } from '@/components/misc/GizmoCorner'
import { requestWarmupStage } from '@/components/Viewport/warmupIntent'
import { useToastSafe } from '@/contexts/ToastContext'
import type { CurvatureKind } from '@/adapters/preferences'
import { MAX_ZEBRA_STRIPES, MIN_ZEBRA_STRIPES } from '@/adapters/preferences'
import { brightnessToSlider, sliderToBrightness } from '@/components/Viewport/brightnessScale'
import type { ShowGroup, ShowGroupState } from '@/components/Viewport/viewOptionsShow'
import { SHOW_GROUPS } from '@/components/Viewport/viewOptionsShow'
import { LENGTH_UNIT_LABEL, LENGTH_UNIT_NAME } from '@/utils/lengthUnit'
import type { LengthUnit } from '@/types/cad'
import '@/components/layout/Glass.css'
import '@/components/Viewport/ViewOptions.css'

export interface ViewOptionsButtonProps {
  // The part editor's document-visibility rows. Absent in the assembly, which
  // has no feature tree to show or hide.
  show?: Record<ShowGroup, ShowGroupState>
  onToggleShow?: (group: ShowGroup) => void
  // Whether ambient occlusion is available (part editor only in v1).
  allowAmbientOcclusion?: boolean
  // The part document's unit, and the page's set_length_unit dispatch. Unlike
  // every other row this is a document edit, so the page owns both halves: the
  // card only reflects the unit and asks for a change. Absent in the assembly,
  // which has no document unit of its own, so the unit row is hidden there.
  lengthUnit?: LengthUnit
  onSetLengthUnit?: (unit: LengthUnit) => void
}

const LENGTH_UNITS: readonly LengthUnit[] = ['mm', 'inch']

const SHOW_LABELS: Record<ShowGroup, string> = {
  planes: 'Planes',
  sketches: 'Sketches',
  origin: 'Origin',
}

interface CheckRowProps {
  label: string
  checked: boolean
  disabled?: boolean
  title?: string
  onToggle: () => void
}

/** One check row. A real button, so Space/Enter and the tab stop come for
 *  free; arrow-key movement is handled on the card. */
function CheckRow({ label, checked, disabled = false, title, onToggle }: CheckRowProps) {
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={checked}
      className={`view-options-row${checked ? ' checked' : ''}`}
      title={title ?? label}
      disabled={disabled}
      data-view-row
      onClick={onToggle}
    >
      <span className="view-options-check" aria-hidden="true">{checked ? '\u2713' : ''}</span>
      <span className="view-options-label">{label}</span>
    </button>
  )
}

function formatRange(range: [number, number]): string {
  const fmt = (v: number) => (Math.abs(v) < 0.0005 ? '0' : v.toFixed(3))
  return `${fmt(range[0])} .. ${fmt(range[1])} 1/mm`
}

export default function ViewOptionsButton({ show, onToggleShow, allowAmbientOcclusion = true, lengthUnit, onSetLengthUnit }: ViewOptionsButtonProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  // How tall the card may stand in the room above the eye. The trigger used to
  // sit above the cube, so the card had the whole window above it; it now sits
  // at the top of the cube, and a short window needs the cap.
  const [cardMaxHeight, setCardMaxHeight] = useState<number | null>(null)

  const shading = useViewOptionsStore(s => s.shading)
  const edges = useViewOptionsStore(s => s.edges)
  const brightness = useViewOptionsStore(s => s.brightness)
  const zebra = useViewOptionsStore(s => s.zebra)
  const zebraStripes = useViewOptionsStore(s => s.zebra_stripes)
  const curvature = useViewOptionsStore(s => s.curvature)
  const curvatureKind = useViewOptionsStore(s => s.curvature_kind)
  const curvatureRange = useViewOptionsStore(s => s.curvature_range)
  const curvatureAutoRange = useViewOptionsStore(s => s.curvatureAutoRange)
  const ambientOcclusion = useViewOptionsStore(s => s.ambient_occlusion)
  const collisionDebug = useViewOptionsStore(s => s.collisionDebug)
  const shaderProbe = useViewOptionsStore(s => s.shaderProbe)
  const docBench = useViewOptionsStore(s => s.docBench)
  const orbitAroundCursor = useViewOptionsStore(s => s.orbit_around_cursor)
  const sectionEnabled = useSectionStore(s => s.enabled)
  const sectionReason = useSectionStore(s => s.disabledReason)
  const sectionPickError = useSectionStore(s => s.pickError)
  const toast = useToastSafe()

  const setShading = useViewOptionsStore(s => s.setShading)
  const setEdges = useViewOptionsStore(s => s.setEdges)
  const setBrightness = useViewOptionsStore(s => s.setBrightness)
  const resetBrightness = useViewOptionsStore(s => s.resetBrightness)
  const setZebra = useViewOptionsStore(s => s.setZebra)
  const setZebraStripes = useViewOptionsStore(s => s.setZebraStripes)
  const setCurvature = useViewOptionsStore(s => s.setCurvature)
  const setCurvatureKind = useViewOptionsStore(s => s.setCurvatureKind)
  const setCurvatureRange = useViewOptionsStore(s => s.setCurvatureRange)
  const setAmbientOcclusion = useViewOptionsStore(s => s.setAmbientOcclusion)
  const setCollisionDebug = useViewOptionsStore(s => s.setCollisionDebug)
  const setDocBench = useViewOptionsStore(s => s.setDocBench)
  const setShaderProbe = useViewOptionsStore(s => s.setShaderProbe)
  const setOrbitAroundCursor = useViewOptionsStore(s => s.setOrbitAroundCursor)
  const commitViewOption = useViewOptionsStore(s => s.commitViewOption)
  const setSectionEnabled = useSectionStore(s => s.setEnabled)

  // A functional updater, not a closure over `open`: two clicks batched into one
  // render must net the real toggle, not both read the same stale value. The
  // card opens upward from a trigger that now sits at the top of the cube, so
  // its height is measured against the room above the trigger on each open
  // (jsdom reports a zero rect; there the stylesheet's 70vh cap stands).
  const measureCard = useCallback((): number | null => {
    const rect = buttonRef.current?.getBoundingClientRect()
    if (!rect || rect.height === 0) return null
    const room = rect.top - 6 - 8  // the card's 6px gap plus the 8px window edge
    return Math.max(120, Math.min(520, window.innerHeight * 0.7, room))
  }, [])

  const toggleOpen = useCallback(() => {
    setOpen(previous => !previous)
    setCardMaxHeight(measureCard())
  }, [measureCard])

  // The section, zebra/curvature and AO programs are only worth compiling once
  // the user is heading for them, and opening this card is the cheap intent
  // signal every one of those entries sits behind. The ref keeps the request
  // out of the updater (it must stay pure) and out of a second StrictMode
  // effect pass.
  const warmupRequestedRef = useRef(false)
  useEffect(() => {
    if (!open) {
      warmupRequestedRef.current = false
      return
    }
    if (warmupRequestedRef.current) return
    warmupRequestedRef.current = true
    requestWarmupStage('section')
    requestWarmupStage('analysis')
    // The assembly card disables the AO row, so it has no AO program to warm.
    if (allowAmbientOcclusion) requestWarmupStage('ao')
  }, [open, allowAmbientOcclusion])

  // Escape and an outside pointer both close. A second eye click goes through
  // the button's own toggle; a row click deliberately does not close, so a
  // user can flip several options while watching the model.
  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      buttonRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  // The section card shows this reason inline, but on a phone the right stack
  // scrolls as one unit and the card can sit off-screen while the user is
  // picking in the viewport. Toast it as well so a missed pick is never silent.
  useEffect(() => {
    if (sectionPickError) toast.warn(sectionPickError)
  }, [sectionPickError, toast])

  // One roving order over the interactive rows. Buttons already answer
  // Space/Enter; this adds the pointer-free movement the plan asks for.
  const onCardKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return
    const card = rootRef.current
    if (!card) return
    const rows = Array.from(card.querySelectorAll<HTMLElement>('[data-view-row]:not([disabled])'))
    if (rows.length === 0) return
    e.preventDefault()
    const at = rows.indexOf(document.activeElement as HTMLElement)
    let next = at
    if (e.key === 'ArrowDown') next = at < 0 ? 0 : (at + 1) % rows.length
    else if (e.key === 'ArrowUp') next = at <= 0 ? rows.length - 1 : at - 1
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = rows.length - 1
    rows[next]?.focus()
  }, [])

  // Clicks inside the card belong to the card: without this, a row click bubbles
  // into the viewport's own pointer handlers (rubber band, click gesture) and a
  // menu interaction reads as a canvas click.
  const stop = useCallback((e: React.SyntheticEvent) => { e.stopPropagation() }, [])

  const effectiveRange: [number, number] | null = curvatureRange ?? curvatureAutoRange
  const stripeDisabled = !shading
  const curvatureDisabled = !shading

  return (
    <div className="view-options" ref={rootRef} onPointerDown={stop} onPointerUp={stop} onClick={stop}>
      <GizmoCornerButton
        ref={buttonRef}
        label="View options"
        icon={iconEyeIcon}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggleOpen}
      />

      {open && (
        <div
          className="view-options-popover glass-panel"
          role="menu"
          aria-label="View options"
          style={cardMaxHeight === null ? undefined : ({ '--view-options-room': `${cardMaxHeight}px` } as CSSProperties)}
          onKeyDown={onCardKeyDown}
        >
          {lengthUnit !== undefined && onSetLengthUnit && (
            <>
              <div className="view-options-heading">Document</div>
              <div className="view-options-segment" role="group" aria-label="Length unit">
                {LENGTH_UNITS.map(unit => {
                  const chosen = lengthUnit === unit
                  return (
                    <button
                      key={unit}
                      type="button"
                      className={`view-options-segment-btn${chosen ? ' active' : ''}`}
                      aria-pressed={chosen}
                      // The visible label is the short suffix; the accessible
                      // name spells the unit out so "in" is not read as a word.
                      aria-label={LENGTH_UNIT_NAME[unit]}
                      title={`Document lengths in ${LENGTH_UNIT_NAME[unit]}`}
                      // The document already reads this unit: asking again
                      // would spend an undo entry on nothing.
                      onClick={() => { if (!chosen) onSetLengthUnit(unit) }}
                      data-view-row
                    >
                      {LENGTH_UNIT_LABEL[unit]}
                    </button>
                  )
                })}
              </div>
              <div className="view-options-divider" />
            </>
          )}

          {show && (
            <>
              <div className="view-options-heading">Show</div>
              {SHOW_GROUPS.map(group => (
                <CheckRow
                  key={group}
                  label={SHOW_LABELS[group]}
                  checked={show[group].visible}
                  disabled={show[group].disabled}
                  onToggle={() => onToggleShow?.(group)}
                />
              ))}
              <div className="view-options-divider" />
            </>
          )}

          <div className="view-options-heading">View</div>
          <CheckRow
            label="Shading"
            checked={shading}
            disabled={!edges}
            title={!edges ? 'Keep at least one layer on' : 'Shading'}
            onToggle={() => setShading(!shading)}
          />
          <CheckRow
            label="Edges"
            checked={edges}
            disabled={!shading}
            title={!shading ? 'Keep at least one layer on' : 'Edges'}
            onToggle={() => setEdges(!edges)}
          />

          <div className="view-options-slider-row">
            <div className="view-options-slider-head">
              <span className="view-options-label">Brightness</span>
              <span className="view-options-value">{brightness.toFixed(2)}</span>
            </div>
            <input
              type="range"
              className="view-options-slider"
              aria-label="Brightness"
              title="Brightness (double-click to reset)"
              min={-1}
              max={1}
              step={0.001}
              value={brightnessToSlider(brightness)}
              aria-valuetext={brightness.toFixed(2)}
              onChange={e => setBrightness(sliderToBrightness(Number(e.target.value)))}
              onPointerUp={() => commitViewOption('brightness')}
              onBlur={() => commitViewOption('brightness')}
              onKeyDown={e => {
                if (e.key === 'ArrowRight') {
                  e.preventDefault()
                  setBrightness(brightness + 0.05)
                } else if (e.key === 'ArrowLeft') {
                  e.preventDefault()
                  setBrightness(brightness - 0.05)
                } else if (e.key === 'PageUp') {
                  e.preventDefault()
                  setBrightness(brightness + 0.25)
                } else if (e.key === 'PageDown') {
                  e.preventDefault()
                  setBrightness(brightness - 0.25)
                }
              }}
              onKeyUp={() => commitViewOption('brightness')}
              onDoubleClick={() => resetBrightness()}
              data-view-row
            />
          </div>

          <CheckRow
            label="Zebra"
            checked={zebra}
            disabled={stripeDisabled}
            title={stripeDisabled ? 'Zebra needs shading' : 'Zebra stripes'}
            onToggle={() => setZebra(!zebra)}
          />
          {zebra && (
            <div className="view-options-slider-row">
              <div className="view-options-slider-head">
                <span className="view-options-label">Stripe width</span>
                <span className="view-options-value">{zebraStripes}</span>
              </div>
              <input
                type="range"
                className="view-options-slider"
                aria-label="Stripe width"
                min={MIN_ZEBRA_STRIPES}
                max={MAX_ZEBRA_STRIPES}
                step={1}
                value={zebraStripes}
                onChange={e => setZebraStripes(Number(e.target.value))}
                onPointerUp={() => commitViewOption('zebra_stripes')}
                onBlur={() => commitViewOption('zebra_stripes')}
                onKeyUp={() => commitViewOption('zebra_stripes')}
                data-view-row
              />
            </div>
          )}

          <CheckRow
            label="Curvature"
            checked={curvature}
            disabled={curvatureDisabled}
            title={curvatureDisabled ? 'Curvature needs shading' : 'Colour by curvature'}
            onToggle={() => setCurvature(!curvature)}
          />
          {curvature && (
            <div className="view-options-curvature">
              <div className="view-options-segment" role="group" aria-label="Curvature kind">
                {(['mean', 'gaussian'] as CurvatureKind[]).map(kind => (
                  <button
                    key={kind}
                    type="button"
                    className={`view-options-segment-btn${curvatureKind === kind ? ' active' : ''}`}
                    aria-pressed={curvatureKind === kind}
                    onClick={() => setCurvatureKind(kind)}
                    data-view-row
                  >
                    {kind === 'mean' ? 'Mean' : 'Gaussian'}
                  </button>
                ))}
              </div>
              <div className="view-options-legend" aria-label="Curvature legend">
                <span className="view-options-legend-bar" />
                <span className="view-options-legend-caption">
                  {effectiveRange ? formatRange(effectiveRange) : 'no parts'}
                  {curvatureRange ? ' (manual)' : ' (auto)'}
                </span>
              </div>
              <div className="view-options-range-row">
                <input
                  type="number"
                  className="view-options-range-input"
                  aria-label="Curvature range minimum"
                  step="0.01"
                  value={curvatureRange?.[0] ?? ''}
                  onChange={e => {
                    if (e.target.value.trim() === '') return
                    const lo = Number(e.target.value)
                    if (!Number.isFinite(lo)) return
                    const hi = curvatureRange?.[1] ?? effectiveRange?.[1] ?? 1
                    setCurvatureRange([lo, Math.max(lo + 1e-4, hi)])
                  }}
                  data-view-row
                />
                <span className="view-options-label">to</span>
                <input
                  type="number"
                  className="view-options-range-input"
                  aria-label="Curvature range maximum"
                  step="0.01"
                  value={curvatureRange?.[1] ?? ''}
                  onChange={e => {
                    if (e.target.value.trim() === '') return
                    const hi = Number(e.target.value)
                    if (!Number.isFinite(hi)) return
                    const lo = curvatureRange?.[0] ?? effectiveRange?.[0] ?? 0
                    setCurvatureRange([Math.min(hi - 1e-4, lo), hi])
                  }}
                  data-view-row
                />
                <button
                  type="button"
                  className="view-options-reset"
                  title="Back to the automatic range"
                  onClick={() => setCurvatureRange(null)}
                  data-view-row
                >
                  Auto
                </button>
              </div>
            </div>
          )}

          <CheckRow
            label="Ambient occlusion"
            checked={ambientOcclusion}
            disabled={!allowAmbientOcclusion || !shading}
            title={!allowAmbientOcclusion
              ? 'Ambient occlusion is a part-editor view for now'
              : (!shading ? 'Ambient occlusion needs shading' : 'Ambient occlusion')}
            onToggle={() => setAmbientOcclusion(!ambientOcclusion)}
          />
          {!allowAmbientOcclusion && (
            <div className="view-options-note" role="status">
              Ambient occlusion is a part-editor view for now.
            </div>
          )}

          <div className="view-options-divider" />
          <div className="view-options-heading">Camera</div>
          <CheckRow
            label="Orbit around cursor"
            checked={orbitAroundCursor}
            title="Right-drag turns about the point on the part under the cursor"
            onToggle={() => setOrbitAroundCursor(!orbitAroundCursor)}
          />

          <div className="view-options-divider" />
          <div className="view-options-heading">Section</div>
          <CheckRow
            label="Section"
            checked={sectionEnabled}
            title="Cut the parts with a plane"
            onToggle={() => setSectionEnabled(!sectionEnabled)}
          />
          {sectionReason && !sectionEnabled && (
            <div className="view-options-note" role="status">{sectionReason}</div>
          )}

          <div className="view-options-divider" />
          <div className="view-options-heading">Debug</div>
          <CheckRow
            label="Collision render"
            checked={collisionDebug}
            title="Draw the ID buffer the pick pass reads"
            onToggle={() => setCollisionDebug(!collisionDebug)}
          />
          <CheckRow
            label="Shader probe"
            checked={shaderProbe}
            title="Log each WebGL program that compiles on first use"
            onToggle={() => setShaderProbe(!shaderProbe)}
          />
          <CheckRow
            label="Doc crossing bench"
            checked={docBench}
            title="Measure the document JSON crossing and clone costs in the console"
            onToggle={() => setDocBench(!docBench)}
          />
        </div>
      )}
    </div>
  )
}
