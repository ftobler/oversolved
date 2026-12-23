import { useRef, useState } from 'react'
import { commitFieldWrites } from './commitFieldWrites'
import type { SelectFieldWidgetProps } from './fieldTypes'
import { InlineFieldHint } from './InlineFieldHint'
import { SegmentThumb, useSegmentThumb } from '@/components/shared/SegmentThumb'

export type TabsFieldProps = SelectFieldWidgetProps

export function TabsField({
  field, value, data, fid, onMutation, onMutationBatch, mutationType, writeContext = { lengthUnit: 'mm' },
}: TabsFieldProps) {
  const shown = field.valueFrom ? field.valueFrom(data) : (value ?? field.default ?? field.options[0].value)
  const options = field.options
  // A mode switch (Boolean operation, Mirror/Pattern subject) decides which
  // fields follow, so it stands alone as a tablist. A value row (extrude's
  // Operation and Direction) names one property beside its label, which is a
  // group of pressed buttons rather than a tab strip.
  const valueRow = field.presentation === 'segmented'
  // A generated id would change between mounts, and the edit panel's markup is
  // pinned across two renders; the feature and field keys name the row stably.
  const labelId = `feature-field-label-${fid}-${field.key}`
  const [focusIndex, setFocusIndex] = useState(() => {
    const idx = options.findIndex((o) => o.value === shown)
    return idx >= 0 ? idx : 0
  })
  const [prevShown, setPrevShown] = useState(shown)
  const buttonsRef = useRef<(HTMLButtonElement | null)[]>([])
  const trackRef = useRef<HTMLDivElement>(null)
  const activeIndex = options.findIndex((o) => o.value === shown)
  useSegmentThumb(trackRef, activeIndex, undefined, fid)

  if (prevShown !== shown) {
    setPrevShown(shown)
    const idx = options.findIndex((o) => o.value === shown)
    setFocusIndex(idx >= 0 ? idx : 0)
  }

  const selectValue = (val: string) => {
    const write = field.getMutation
      ? field.getMutation(val, data, writeContext)
      : { field: field.key, value: val }
    commitFieldWrites(write, mutationType, { fid, onMutation, onMutationBatch })
  }

  const move = (next: number, current: number) => {
    if (next === current) return
    setFocusIndex(next)
    buttonsRef.current[next]?.focus()
    selectValue(options[next].value)
  }

  const track = (
    <div
      ref={trackRef}
      className={`segment-track feature-field-tabs${valueRow ? ' feature-field-tabs--value' : ''}`}
      role={valueRow ? 'group' : 'tablist'}
      // The value row's visible label names its group; naming the group twice
      // (label text plus aria-label) would make a screen reader say it twice.
      aria-labelledby={valueRow ? labelId : undefined}
      aria-label={valueRow ? undefined : field.label}
      onClick={(e) => e.stopPropagation()}
    >
      <SegmentThumb />
      {options.map((o, i) => {
        const active = o.value === shown
        return (
          <button
            key={o.value}
            type="button"
            role={valueRow ? undefined : 'tab'}
            aria-selected={valueRow ? undefined : active}
            aria-pressed={valueRow ? active : undefined}
            tabIndex={i === focusIndex ? 0 : -1}
            title={o.title}
            className={`segment-item feature-field-tab${active ? ' active' : ''}`}
            ref={(el) => { buttonsRef.current[i] = el }}
            onClick={(e) => {
              e.stopPropagation()
              if (o.value === shown) return
              setFocusIndex(i)
              selectValue(o.value)
            }}
            onFocus={() => setFocusIndex(i)}
            onKeyDown={(e) => {
              let next = i
              if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = Math.min(options.length - 1, i + 1)
              else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = Math.max(0, i - 1)
              else if (e.key === 'Home') next = 0
              else if (e.key === 'End') next = options.length - 1
              else return
              e.preventDefault()
              e.stopPropagation()
              move(next, i)
            }}
          >
            {o.label}
          </button>
        )
      })}
    </div>
  )

  return (
    <>
      {valueRow
        ? (
          <div className="feature-field-row">
            <span className="feature-field-label" id={labelId}>{field.label}</span>
            {track}
          </div>
        )
        : track}
      {field.hint !== undefined && <InlineFieldHint text={field.hint} />}
    </>
  )
}
