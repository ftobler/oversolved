// The assembly editor's one dialog for both one-shot array modes. It owns
// only the draft and the live validation verdict; the page re-reads the live
// document and plans the copies on confirm.

import { useState } from 'react'
import Dialog from '@/components/dialogs/Dialog'
import { WheelNumberInput } from '@/components/editors/widgets/WheelNumberInput'
import { Switch } from '@/components/shared/Switch'
import { TabsField } from '@/components/editors/widgets/TabsField'
import type { SelectFieldDef } from '@/components/editors/widgets/fieldTypes'
import type { ArrayAxis, ArrayMode, ArrayParams, CircularArrayParams, LinearArrayParams } from '@/utils/assemblyArray'
import { validateArrayParams } from '@/utils/assemblyArray'
import '@/components/layout/Glass.css'
import '@/components/dialogs/AssemblyArrayDialog.css'

export interface AssemblyArrayDialogProps {
  isOpen: boolean
  mode: ArrayMode
  sourceCount: number
  onConfirm: (mode: ArrayMode, params: ArrayParams) => void
  onCancel: () => void
}

interface LinearDraft {
  count: string
  pitch: string
  axis: ArrayAxis
  invert: boolean
  centered: boolean
}

interface CircularDraft {
  count: string
  angle: string
  equalSpacing: boolean
  centered: boolean
  axis: ArrayAxis
  invertAxis: boolean
}

const DEFAULT_LINEAR: LinearDraft = {
  count: '2',
  pitch: '20',
  axis: 'x',
  invert: false,
  centered: false,
}

const DEFAULT_CIRCULAR: CircularDraft = {
  count: '4',
  angle: '360',
  equalSpacing: true,
  centered: false,
  axis: 'y',
  invertAxis: false,
}

const AXIS_OPTIONS = [
  { value: 'x', label: 'X' },
  { value: 'y', label: 'Y' },
  { value: 'z', label: 'Z' },
]

function parsedNumber(text: string): number {
  const trimmed = text.trim()
  return trimmed === '' ? NaN : Number(trimmed)
}

function linearParams(draft: LinearDraft): LinearArrayParams {
  return {
    count: parsedNumber(draft.count),
    pitch: parsedNumber(draft.pitch),
    axis: draft.axis,
    invert: draft.invert,
    centered: draft.centered,
  }
}

function circularParams(draft: CircularDraft): CircularArrayParams {
  return {
    count: parsedNumber(draft.count),
    angle: parsedNumber(draft.angle),
    equalSpacing: draft.equalSpacing,
    centered: draft.centered,
    axis: draft.axis,
    invertAxis: draft.invertAxis,
  }
}

function NumberRow({ label, value, quantity, onChange }: {
  label: string
  value: string
  quantity: 'count' | 'length' | 'angle'
  onChange: (raw: string) => void
}) {
  return (
    <label className="feature-field-row">
      <span className="feature-field-label">{label}</span>
      <WheelNumberInput
        ariaLabel={label}
        title={label}
        value={value}
        quantity={quantity}
        onChange={onChange}
        onStep={next => onChange(String(next))}
      />
    </label>
  )
}

function SwitchRow({ label, checked, onChange }: {
  label: string
  checked: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <label className="feature-field-row">
      <span className="feature-field-label">{label}</span>
      <Switch label={label} checked={checked} onChange={onChange} />
    </label>
  )
}

function AxisRow({ label, value, onChange }: {
  label: string
  value: ArrayAxis
  onChange: (next: ArrayAxis) => void
}) {
  const key = `${label.toLowerCase()}_axis`
  const field: SelectFieldDef = {
    type: 'select',
    key,
    label,
    default: value,
    presentation: 'segmented',
    options: AXIS_OPTIONS,
  }
  return (
    <TabsField
      field={field}
      value={value}
      data={{ [key]: value }}
      fid="assembly-array"
      mutationType="array_axis"
      onMutation={(mutation) => {
        if ('value' in mutation && typeof mutation.value === 'string') {
          onChange(mutation.value as ArrayAxis)
        }
      }}
    />
  )
}

export default function AssemblyArrayDialog({
  isOpen,
  mode,
  sourceCount,
  onConfirm,
  onCancel,
}: AssemblyArrayDialogProps) {
  const [linear, setLinear] = useState<LinearDraft>(() => ({ ...DEFAULT_LINEAR }))
  const [circular, setCircular] = useState<CircularDraft>(() => ({ ...DEFAULT_CIRCULAR }))
  const [wasOpen, setWasOpen] = useState(isOpen)
  const [shownMode, setShownMode] = useState(mode)

  // A fresh open or a mode change starts from that mode's defaults, but never
  // while the user is still typing in the same mode.
  if (isOpen !== wasOpen || mode !== shownMode) {
    setWasOpen(isOpen)
    setShownMode(mode)
    if (isOpen) {
      setLinear({ ...DEFAULT_LINEAR })
      setCircular({ ...DEFAULT_CIRCULAR })
    }
  }

  const title = mode === 'linear' ? 'Linear array' : 'Circular array'
  const linearValue = linearParams(linear)
  const circularValue = circularParams(circular)
  const validation = mode === 'linear'
    ? validateArrayParams('linear', linearValue, sourceCount)
    : validateArrayParams('circular', circularValue, sourceCount)
  const params: ArrayParams = mode === 'linear' ? linearValue : circularValue
  const oneOnly = validation.ok && params.count === 1
  const error = validation.ok ? null : validation.error
  const canConfirm = validation.ok && !oneOnly

  const handleConfirm = () => {
    if (!canConfirm) return
    if (mode === 'linear') onConfirm('linear', linearValue)
    else onConfirm('circular', circularValue)
  }

  return (
    <Dialog
      isOpen={isOpen}
      title={title}
      onClose={onCancel}
      onConfirm={handleConfirm}
      confirmDisabled={!canConfirm}
      className="assembly-array-dialog"
    >
      {mode === 'linear' ? (
        <>
          <NumberRow
            label="Count"
            value={linear.count}
            quantity="count"
            onChange={count => setLinear(prev => ({ ...prev, count }))}
          />
          <NumberRow
            label="Pitch"
            value={linear.pitch}
            quantity="length"
            onChange={pitch => setLinear(prev => ({ ...prev, pitch }))}
          />
          <AxisRow
            label="Direction"
            value={linear.axis}
            onChange={axis => setLinear(prev => ({ ...prev, axis }))}
          />
          <SwitchRow
            label="Invert"
            checked={linear.invert}
            onChange={invert => setLinear(prev => ({ ...prev, invert }))}
          />
          <SwitchRow
            label="Centered"
            checked={linear.centered}
            onChange={centered => setLinear(prev => ({ ...prev, centered }))}
          />
        </>
      ) : (
        <>
          <NumberRow
            label="Count"
            value={circular.count}
            quantity="count"
            onChange={count => setCircular(prev => ({ ...prev, count }))}
          />
          <NumberRow
            label="Angle"
            value={circular.angle}
            quantity="angle"
            onChange={angle => setCircular(prev => ({ ...prev, angle }))}
          />
          <SwitchRow
            label="Equal spacing"
            checked={circular.equalSpacing}
            onChange={equalSpacing => setCircular(prev => ({ ...prev, equalSpacing }))}
          />
          <SwitchRow
            label="Centered"
            checked={circular.centered}
            onChange={centered => setCircular(prev => ({ ...prev, centered }))}
          />
          <AxisRow
            label="Axis"
            value={circular.axis}
            onChange={axis => setCircular(prev => ({ ...prev, axis }))}
          />
          <SwitchRow
            label="Invert axis"
            checked={circular.invertAxis}
            onChange={invertAxis => setCircular(prev => ({ ...prev, invertAxis }))}
          />
        </>
      )}
      {error !== null && (
        <p className="assembly-array-message assembly-array-message--error" role="alert">{error}</p>
      )}
      {oneOnly && (
        <p className="assembly-array-message" role="status">1 keeps only the original</p>
      )}
    </Dialog>
  )
}
