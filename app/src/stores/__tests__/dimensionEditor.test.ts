import { describe, it, expect, afterEach, vi } from 'vitest'
import { dimensionEditorIcon, dimensionInputValue, formatDimensionInput, openDimensionEditor } from '@/stores/dimensionEditor'
import { setSketchCallback, clearSketchCallbacks } from '@/stores/sketchEditorCallbacks'
import type { DialogState } from '@/stores/sketchEditorTypes'
import type { PartDoc } from '@/types/cad'
import { CONSTRAINT_BY_KIND } from '@/registry/constraintRegistry'
import { TOOL_DEFS } from '@/components/Toolbar/tools/toolsConfig'
import { iconUrl } from '@/components/Toolbar/tools/toolUtils'

function expressionDoc(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [
      { id: 'w', kind: 'variable', label: 'width', variable: { expression: 40 } },
      {
        id: 'sk1', kind: 'sketch',
        constraints: [{ id: 'c1', kind: 'length', target: '$l1', value: 'width/2' }],
      },
    ],
  } as unknown as PartDoc
}

function openEditor(): DialogState {
  const captured: { current: DialogState | null } = { current: null }
  setSketchCallback('openDialog', (state) => { captured.current = state })
  setSketchCallback('getDoc', () => expressionDoc())
  openDimensionEditor({
    featureId: 'sk1', cid: 'c1', clientPos: [0, 0],
    value: 20, kind: 'length', label: 'Length', quantity: 'length',
  })
  if (captured.current === null) throw new Error('the dialog did not open')
  return captured.current
}

afterEach(() => {
  clearSketchCallbacks()
})

describe('formatDimensionInput', () => {
  it('shows at most five decimals with trailing zeros trimmed', () => {
    expect(formatDimensionInput(2.459687246427)).toBe('2.45969')
    expect(formatDimensionInput(2.46)).toBe('2.46')
    expect(formatDimensionInput(90)).toBe('90')
    expect(formatDimensionInput(12345.12345)).toBe('12345.12345')
  })

  it('rounds a value finer than the box can show to a plain zero', () => {
    expect(formatDimensionInput(1e-7)).toBe('0')
    expect(formatDimensionInput(0)).toBe('0')
  })

  it('keeps a negative sign', () => {
    expect(formatDimensionInput(-12345.12345)).toBe('-12345.12345')
    expect(formatDimensionInput(-2.5)).toBe('-2.5')
  })
})

describe('dimensionInputValue', () => {
  it('stores every plain literal spelling as a number', () => {
    for (const [text, number] of [
      ['42', 42], ['42.5', 42.5], ['.5', 0.5], ['5.', 5],
      ['+5', 5], ['-5', -5], ['1e3', 1000], [' -2.5E-2 ', -0.025],
    ] as const) {
      expect(dimensionInputValue(text), text).toBe(number)
    }
  })

  it('keeps an expression as trimmed text', () => {
    expect(dimensionInputValue(' width/2 ')).toBe('width/2')
    expect(dimensionInputValue('25.4*3')).toBe('25.4*3')
    expect(dimensionInputValue('')).toBe('')
  })
})

describe('dimension value expressions', () => {
  it('confirms an expression as typed and a plain literal as its number', () => {
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    const dialog = openEditor()
    expect(dialog.validate!('width/2')).toBeNull()
    dialog.onConfirm('width/2')
    expect(handler).toHaveBeenLastCalledWith({
      type: 'set_constraint_value', featureId: 'sk1', constraintId: 'c1', value: 'width/2',
    })
    dialog.onConfirm('12')
    expect(handler).toHaveBeenLastCalledWith({
      type: 'set_constraint_value', featureId: 'sk1', constraintId: 'c1', value: 12,
    })
  })

  it('re-opens a stored expression as the box default and keeps an unchanged confirm inert', () => {
    const handler = vi.fn()
    const captured: { current: DialogState | null } = { current: null }
    setSketchCallback('onMutation', handler)
    setSketchCallback('openDialog', (state) => { captured.current = state })
    setSketchCallback('getDoc', () => expressionDoc())
    openDimensionEditor({
      featureId: 'sk1', cid: 'c1', clientPos: [0, 0],
      value: 20, storedValue: 'width/2', kind: 'length', label: 'Length', quantity: 'length',
    })
    if (captured.current === null) throw new Error('the dialog did not open')
    // The default is the stored text, so confirming it cannot rewrite the
    // rounded label number over the expression.
    expect(captured.current.defaultValue).toBe('width/2')
    captured.current.onConfirm('width/2')
    expect(handler).not.toHaveBeenCalled()
  })

  it('refuses an unknown variable in the box', () => {
    const dialog = openEditor()
    // The dialog's own contract: the UI calls validate before onConfirm, so a
    // refusal here is what keeps the mutation from being dispatched.
    expect(dialog.validate!('depth')).toContain('unknown variable "depth"')
  })
})

describe('dimensionEditorIcon', () => {
  const toolIcon = iconUrl(TOOL_DEFS.dimension.icon)

  it('falls back to the dimension tool icon for every linear kind', () => {
    for (const kind of ['length', 'radius', 'diameter', 'point_distance', 'point_distance_x', 'point_distance_y', 'line_distance']) {
      expect(dimensionEditorIcon(kind), kind).toBe(toolIcon)
    }
  })

  it('uses the angular icon the registry names for an angle', () => {
    expect(CONSTRAINT_BY_KIND.get('angle')?.dimensionIcon).toBe('dimension-angle')
    expect(dimensionEditorIcon('angle')).toBe(iconUrl('dimension-angle'))
    expect(dimensionEditorIcon('angle')).not.toBe(toolIcon)
  })

  it('falls back to the tool icon for a kind with no override and for an unknown kind', () => {
    expect(dimensionEditorIcon(undefined)).toBe(toolIcon)
    expect(dimensionEditorIcon('not_a_constraint')).toBe(toolIcon)
    // Only angle overrides today: a future angular kind sets the field, every
    // other kind keeps the tool glyph with no code change.
    for (const def of CONSTRAINT_BY_KIND.values()) {
      if (def.kind === 'angle') continue
      expect(def.dimensionIcon, def.kind).toBeUndefined()
    }
  })
})
