import { useRef, useState, useEffect, type CSSProperties } from 'react'
import './PartColorPopover.css'
import SurfaceFinishMenu from '@/pages/SurfaceFinishMenu'
import type { Mutation, PartFinish } from '@/types/cad'
import { useEditorState } from '@/hooks/useEditorState'
import { DEFAULT_PART_ROUGHNESS, normalizeHexColor, PART_COLOR_PALETTE } from '@/utils/core/partColors'

interface PartColorPopoverProps {
  popover: { partId: string; position: [number, number]; session?: number } | null
  onColorSet: (partId: string, color: string) => void
  onTransparencySet: (partId: string, t: number) => void
  onMetalnessSet: (partId: string, m: number) => void
  onRoughnessSet: (partId: string, r: number) => void
  onTransmissionSet: (partId: string, t: number) => void
  onFinishSet: (partId: string, finish: PartFinish | null) => void
  onCancel: () => void
  onApply: (mutation: Mutation) => void
}

interface InnerProps extends PartColorPopoverProps {
  popover: { partId: string; position: [number, number] }
}

const formatPercent = (val: number): string => `${(val * 100).toFixed(0)}%`

// One 0..1 material slider row (opacity / metalness / roughness / transmission).
function MaterialSlider({
  label,
  value,
  onChange,
  display = formatPercent,
}: {
  label: string
  value: number
  onChange: (val: number) => void
  display?: (val: number) => string
}) {
  return (
    <div className="part-color-popover-row">
      <span className="part-color-popover-label">{label}</span>
      <input
        type="range"
        min="0"
        max="1"
        step="0.01"
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="part-slider"
        // The accent part of the track runs to the thumb's centre (CSS --fill).
        style={{ '--v': value } as CSSProperties}
      />
      <span className="part-slider-value">{display(value)}</span>
    </div>
  )
}

// Separate inner component so `key={bodyId}` re-mounts with fresh draft state
function PartColorPopoverInner({
  popover,
  onColorSet,
  onTransparencySet,
  onMetalnessSet,
  onRoughnessSet,
  onTransmissionSet,
  onFinishSet,
  onCancel,
  onApply,
}: InnerProps) {
  const partStyle = useEditorState(s => s.partStyle)
  const style = partStyle[popover.partId]

  const popoverRef = useRef<HTMLDivElement>(null)
  const [colorDraft, setColorDraft] = useState(() => normalizeHexColor(style?.color) || '#6AB59B')
  const [transparencyDraft, setTransparencyDraft] = useState(style?.transparency ?? 0)
  const [metalnessDraft, setMetalnessDraft] = useState(style?.metalness ?? 0)
  const [roughnessDraft, setRoughnessDraft] = useState(style?.roughness ?? DEFAULT_PART_ROUGHNESS)
  const [transmissionDraft, setTransmissionDraft] = useState(style?.transmission ?? 0)
  const [finishDraft, setFinishDraft] = useState<PartFinish | null>(style?.finish ?? null)

  // Anchor the popover so the click point sits at its vertical midpoint,
  // keeping the whole panel inside the viewport.
  const [adjustedTop, setAdjustedTop] = useState(() => popover.position[1] + 6)
  useEffect(() => {
    requestAnimationFrame(() => {
      const el = popoverRef.current
      if (!el) return
      const h = el.getBoundingClientRect().height
      const vh = window.innerHeight
      const half = h / 2
      const ideal = popover.position[1]
      const clamped = Math.max(half, Math.min(ideal, vh - half))
      setAdjustedTop(clamped)
      const firstInput = el.querySelector('input, button') as HTMLElement | null
      firstInput?.focus()
    })
  }, [popover.position])

  return (
    <div
      ref={popoverRef}
      className="part-color-popover"
      tabIndex={-1}
      style={{ left: popover.position[0], top: adjustedTop, transform: 'translateY(-50%)' }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          onCancel()
          return
        }
        if (e.key === 'Tab') {
          const container = popoverRef.current
          if (!container) return
          const focusable = container.querySelectorAll<HTMLElement>(
            'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
          if (focusable.length === 0) return
          const first = focusable[0]
          const last = focusable[focusable.length - 1]
          if (e.shiftKey) {
            if (document.activeElement === first) {
              e.preventDefault()
              last.focus()
            }
          } else {
            if (document.activeElement === last) {
              e.preventDefault()
              first.focus()
            }
          }
        }
      }}
    >
      <div className="part-color-popover-header">
        <span className="material-icons-outlined part-color-popover-icon">palette</span>
        <h3 className="part-color-popover-title">Part Color</h3>
        <button
          className="part-color-popover-close-btn"
          onClick={onCancel}
          title="Close"
          type="button"
        >
          <span className="material-icons">close</span>
        </button>
      </div>
      <div className="part-color-popover-divider" />
      <div className="part-color-popover-body">
        <div className="part-color-popover-row">
          <span className="part-color-popover-label">Color</span>
          <div className="part-color-field">
            <span
              className="part-color-swatch-mini"
              style={{ background: normalizeHexColor(colorDraft) || 'transparent' }}
            />
            <input
              type="text"
              className="part-color-input"
              value={colorDraft}
              onChange={(e) => {
                const val = e.target.value.toUpperCase()
                setColorDraft(val)
                const normalized = normalizeHexColor(val)
                if (normalized) {
                  onColorSet(popover.partId, normalized)
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const normalized = normalizeHexColor(colorDraft)
                  if (normalized) {
                    onApply({ type: 'set_part_color', bodyId: popover.partId, color: normalized })
                  }
                }
              }}
              placeholder="#RRGGBB"
            />
          </div>
        </div>
        <MaterialSlider
          label="Opacity"
          value={transparencyDraft}
          onChange={(val) => {
            setTransparencyDraft(val)
            onTransparencySet(popover.partId, val)
          }}
          display={(val) => `${((1 - val) * 100).toFixed(0)}%`}
        />
        <MaterialSlider
          label="Metalness"
          value={metalnessDraft}
          onChange={(val) => {
            setMetalnessDraft(val)
            onMetalnessSet(popover.partId, val)
          }}
        />
        <MaterialSlider
          label="Roughness"
          value={roughnessDraft}
          onChange={(val) => {
            setRoughnessDraft(val)
            onRoughnessSet(popover.partId, val)
          }}
        />
        <MaterialSlider
          label="Transmission"
          value={transmissionDraft}
          onChange={(val) => {
            setTransmissionDraft(val)
            onTransmissionSet(popover.partId, val)
          }}
        />
        <div className="part-color-popover-row">
          <span className="part-color-popover-label">Surface</span>
          <SurfaceFinishMenu
            finish={finishDraft}
            onChange={(finish) => {
              setFinishDraft(finish)
              onFinishSet(popover.partId, finish)
            }}
          />
        </div>
        <div className="part-color-swatches">
          {PART_COLOR_PALETTE.map(c => (
            <button
              key={c}
              className={`part-color-swatch ${normalizeHexColor(colorDraft) === c ? 'selected' : ''}`}
              style={{ background: c }}
              title={c}
              onClick={() => {
                setColorDraft(c)
                onColorSet(popover.partId, c)
              }}
            />
          ))}
        </div>
      </div>
      {/* Confirm first, like the dialog shell's footer: the popover is chrome of
          the same family and should not invert the pair. */}
      <div className="part-color-popover-actions">
        <button
          className="btn btn-primary"
          disabled={!normalizeHexColor(colorDraft)}
          onClick={() => {
            const normalized = normalizeHexColor(colorDraft)
            if (!normalized) return
            onApply({ type: 'set_part_color', bodyId: popover.partId, color: normalized })
          }}
        >
          Apply
        </button>
        <button className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}

export default function PartColorPopover(props: PartColorPopoverProps) {
  if (!props.popover) return null
  // Include session so re-opening the same body always re-mounts with fresh draft state
  const key = `${props.popover.partId}-${props.popover.session ?? 0}`
  return <PartColorPopoverInner key={key} {...props} popover={props.popover} />
}
