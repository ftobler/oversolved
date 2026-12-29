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

  it('refuses an unknown name in the box', () => {
    const dialog = openEditor()
    // The dialog's own contract: the UI calls validate before onConfirm, so a
    // refusal here is what keeps the mutation from being dispatched.
    expect(dialog.validate!('depth')).toContain('unknown name "depth"')
  })
})

describe('a dimension that names another of its sketch', () => {
  function pairDoc(): PartDoc {
    return {
      version: 1, kind: 'part',
      features: [{
        id: 'sk1', kind: 'sketch',
        constraints: [
          { id: 'c1', kind: 'length', target: '$l1', value: 10, name: 'a' },
          { id: 'c2', kind: 'length', target: '$l2', value: 'a*2', name: 'b' },
        ],
      }],
    } as unknown as PartDoc
  }

  function openRow(cid: string, extra: Partial<Parameters<typeof openDimensionEditor>[0]> = {}): DialogState {
    const captured: { current: DialogState | null } = { current: null }
    setSketchCallback('openDialog', (state) => { captured.current = state })
    setSketchCallback('getDoc', () => pairDoc())
    openDimensionEditor({
      featureId: 'sk1', cid, clientPos: [0, 0],
      value: 10, kind: 'length', label: 'Length', quantity: 'length', ...extra,
    })
    return captured.current!
  }

  it('accepts the name and still applies the value rule', () => {
    const dialog = openRow('c2')
    expect(dialog.validate!('a*3')).toBeNull()
    expect(dialog.validate!('a-20')).toContain('must be greater than 0')
  })

  it('refuses a loop with its path', () => {
    expect(openRow('c1').validate!('b/2')).toContain('"a" depends on itself: a, b, a')
  })

  it('leaves the switch and the typed value alone when Driven is refused', () => {
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    const dialog = openRow('c1', { onDrivenChange: () => false })
    dialog.onPreview!('14')
    expect(dialog.toggle!.onChange!(true)).toBe(false)
    expect(handler).toHaveBeenLastCalledWith(expect.objectContaining({ value: 14 }))
    // The row still drives, so the box keeps writing.
    dialog.onPreview!('15')
    expect(handler).toHaveBeenLastCalledWith(expect.objectContaining({ value: 15 }))
  })
})

describe('dimension name field', () => {
  it('validates the name with the shared rule and writes value plus name on confirm', () => {
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    const captured: { current: DialogState | null } = { current: null }
    setSketchCallback('openDialog', (state) => { captured.current = state })
    setSketchCallback('getDoc', () => expressionDoc())
    openDimensionEditor({
      featureId: 'sk1', cid: 'c1', clientPos: [0, 0],
      value: 20, kind: 'length', label: 'Length', quantity: 'length',
    })
    const dialog = captured.current!
    expect(dialog.name).toBeDefined()
    expect(dialog.name!.defaultValue).toBe('')
    expect(dialog.name!.validate!('my-var')).toBe(
      'Name refused: "my-var" is not a valid name: use letters, digits and _ only '
        + '(a - reads as minus in an expression). Try "my_var".',
    )
    expect(dialog.name!.validate!('width')).toBe(
      'Name refused: An expression named "width" already exists.',
    )
    expect(dialog.name!.validate!('slot_len')).toBeNull()
    dialog.onConfirm('width/2', 'slot_len')
    expect(handler.mock.calls.map(call => call[0])).toEqual([
      { type: 'set_constraint_value', featureId: 'sk1', constraintId: 'c1', value: 'width/2' },
      { type: 'set_constraint_name', featureId: 'sk1', constraintId: 'c1', name: 'slot_len' },
    ])
  })

  it('writes nothing for an unchanged name and clears with null', () => {
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    const captured: { current: DialogState | null } = { current: null }
    setSketchCallback('openDialog', (state) => { captured.current = state })
    setSketchCallback('getDoc', () => expressionDoc())
    openDimensionEditor({
      featureId: 'sk1', cid: 'c1', clientPos: [0, 0],
      value: 20, storedValue: 20, kind: 'length', label: 'Length', quantity: 'length',
      name: 'slot_len',
    })
    const dialog = captured.current!
    expect(dialog.name!.defaultValue).toBe('slot_len')
    dialog.onConfirm('20', 'slot_len')
    expect(handler).not.toHaveBeenCalled()
    dialog.onConfirm('20', '')
    expect(handler).toHaveBeenLastCalledWith({
      type: 'set_constraint_name', featureId: 'sk1', constraintId: 'c1', name: null,
    })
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

describe('live preview writes', () => {
  function open(extra: Partial<Parameters<typeof openDimensionEditor>[0]> = {}): DialogState {
    const captured: { current: DialogState | null } = { current: null }
    setSketchCallback('openDialog', (state) => { captured.current = state })
    setSketchCallback('getDoc', () => expressionDoc())
    openDimensionEditor({
      featureId: 'sk1', cid: 'c1', clientPos: [0, 0],
      value: 18, storedValue: 17.999999999, kind: 'length', label: 'Length', quantity: 'length',
      ...extra,
    })
    if (captured.current === null) throw new Error('the dialog did not open')
    return captured.current
  }

  it('writes each previewed draft as the value it types', () => {
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    const dialog = open()
    expect(dialog.defaultValue).toBe('18')
    dialog.onPreview!('1')
    dialog.onPreview!('14')
    dialog.onPreview!('width/4')
    expect(handler.mock.calls.map(call => call[0].value)).toEqual([1, 14, 'width/4'])
    expect(handler).toHaveBeenLastCalledWith({
      type: 'set_constraint_value', featureId: 'sk1', constraintId: 'c1', value: 'width/4',
    })
  })

  it('restores the exact stored value when the draft returns to the opening text', () => {
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    const dialog = open()
    dialog.onPreview!('14')
    dialog.onPreview!('18')
    expect(handler).toHaveBeenLastCalledWith(expect.objectContaining({ value: 17.999999999 }))
    // Back at the original, the confirm has nothing left to write.
    dialog.onConfirm('18')
    expect(handler).toHaveBeenCalledTimes(2)
  })

  it('writes nothing more on a confirm of the previewed text', () => {
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    const dialog = open()
    dialog.onPreview!('14')
    dialog.onConfirm('14')
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('still writes a confirmed draft no preview saw', () => {
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    const dialog = open()
    dialog.onConfirm('14')
    expect(handler).toHaveBeenCalledWith(expect.objectContaining({ value: 14 }))
  })

  it('scales on every placement write and moves the camera once on confirm', () => {
    // The engine reports each write's factor from the gesture's opening, so
    // the last one is the overall factor already.
    const factors = [1 / 18, 14 / 18]
    const handler = vi.fn(() => ({ ok: true, scaled: factors.shift() }))
    const onScaled = vi.fn()
    const onCommit = vi.fn()
    setSketchCallback('onMutation', handler)
    const dialog = open({
      storedValue: undefined,
      rescaleAbout: [1, 2],
      onScaled,
      placement: { onCommit, onCancel: vi.fn() },
    })
    dialog.onPreview!('1')
    dialog.onPreview!('14')
    expect(handler.mock.calls.map(call => (call as unknown[])[0])).toEqual([
      expect.objectContaining({ value: 1, rescale_about: [1, 2] }),
      expect.objectContaining({ value: 14, rescale_about: [1, 2] }),
    ])
    expect(onScaled).not.toHaveBeenCalled()
    dialog.onConfirm('14')
    expect(onScaled).toHaveBeenCalledTimes(1)
    expect(onScaled.mock.calls[0][0]).toBeCloseTo(14 / 18, 12)
    expect(onScaled.mock.calls[0][1]).toEqual([1, 2])
    expect(onCommit).toHaveBeenCalledTimes(1)
  })

  it('moves the camera not at all when the last draft returns to the opening text', () => {
    const replies = [{ ok: true, scaled: 1 / 18 }, { ok: true }]
    const handler = vi.fn(() => replies.shift())
    const onScaled = vi.fn()
    setSketchCallback('onMutation', handler)
    const dialog = open({
      storedValue: undefined,
      rescaleAbout: [1, 2],
      onScaled,
      placement: { onCommit: vi.fn(), onCancel: vi.fn() },
    })
    dialog.onPreview!('1')
    dialog.onPreview!('18')
    dialog.onConfirm('18')
    expect(onScaled).not.toHaveBeenCalled()
  })

  it('keeps the last factor when another draft is a no-op write', () => {
    const reports = [
      { ok: true, scaled: 1 / 18 },
      { ok: true, scaled: 14 / 18 },
      { ok: true, createdIds: [], noOp: true },
    ]
    const handler = vi.fn(() => reports.shift())
    const onScaled = vi.fn()
    setSketchCallback('onMutation', handler)
    const dialog = open({
      storedValue: undefined,
      rescaleAbout: [1, 2],
      onScaled,
      placement: { onCommit: vi.fn(), onCancel: vi.fn() },
    })
    dialog.onPreview!('1')
    dialog.onPreview!('14')
    dialog.onPreview!('14.')
    dialog.onConfirm('14.')
    expect(onScaled).toHaveBeenCalledTimes(1)
    expect(onScaled.mock.calls[0][0]).toBeCloseTo(14 / 18, 12)
  })

  it('multiplies only across a gesture reopen, keeping the factor from the opening', () => {
    // First gesture scales to 1/18. An outside edit banks it; the reopen's
    // write reports a factor measured from the reopened snapshot (1), so the
    // overall factor is 1/18 * 14 and the next write in that gesture replaces
    // it with 1/18 * 12 rather than multiplying 14 again.
    const reports = [1 / 18, 14, 12]
    const handler = vi.fn(() => ({ ok: true, scaled: reports.shift() }))
    let gesture = 'g1'
    const onScaled = vi.fn()
    setSketchCallback('onMutation', handler)
    const dialog = open({
      storedValue: undefined,
      rescaleAbout: [0, 0],
      onScaled,
      placement: {
        onCommit: vi.fn(),
        onCancel: vi.fn(),
        onBeforeWrite: () => gesture,
      },
    })
    dialog.onPreview!('1')
    gesture = 'g2'
    dialog.onPreview!('14')
    dialog.onPreview!('12')
    dialog.onConfirm('12')
    expect(onScaled).toHaveBeenCalledTimes(1)
    expect(onScaled.mock.calls[0][0]).toBeCloseTo(12 / 18, 12)
  })

  it('moves the camera once when Flip side banks scaled live writes', () => {
    const handler = vi.fn(() => ({ ok: true, scaled: 2 }))
    const onScaled = vi.fn()
    const onFlip = vi.fn()
    setSketchCallback('onMutation', handler)
    const dialog = open({
      storedValue: undefined, rescaleAbout: [0, 0], onScaled, onFlip,
      placement: { onCommit: vi.fn(), onCancel: vi.fn() },
    })
    dialog.onPreview!('36')
    dialog.extraAction!.onClick()
    expect(onScaled).toHaveBeenCalledWith(2, [0, 0])
    expect(onFlip).toHaveBeenCalledTimes(1)
  })

  it('re-opens the gesture before every live write', () => {
    const order: string[] = []
    setSketchCallback('onMutation', () => { order.push('write') })
    const dialog = open({
      placement: { onCommit: vi.fn(), onCancel: vi.fn(), onBeforeWrite: () => { order.push('reopen') } },
    })
    dialog.onPreview!('14')
    dialog.onPreview!('12')
    expect(order).toEqual(['reopen', 'write', 'reopen', 'write'])
  })

  it('puts the original value back before turning the reference on', () => {
    const handler = vi.fn()
    const onDrivenChange = vi.fn((driven: boolean) => {
      handler({ type: 'set_constraint_driven', driven })
    })
    setSketchCallback('onMutation', handler)
    const dialog = open({ onDrivenChange })
    dialog.onPreview!('14')
    dialog.toggle!.onChange!(true)
    expect(handler.mock.calls.map(call => call[0])).toEqual([
      expect.objectContaining({ type: 'set_constraint_value', value: 14 }),
      expect.objectContaining({ type: 'set_constraint_value', value: 17.999999999 }),
      { type: 'set_constraint_driven', driven: true },
    ])
    // A driven row takes no more previews: the box only measures.
    dialog.onPreview!('12')
    expect(handler).toHaveBeenCalledTimes(3)
  })

  it('hands an angle back as the number it stores, which is the number it shows', () => {
    // A supplement-wedge angle stores its shown number and a flag, so the
    // restore needs no wedge reading of its own.
    const handler = vi.fn()
    setSketchCallback('onMutation', handler)
    const dialog = open({ kind: 'angle', quantity: 'angle', value: 30, storedValue: 30 })
    dialog.onPreview!('35')
    dialog.onPreview!('30')
    expect(handler).toHaveBeenLastCalledWith(expect.objectContaining({ value: 30 }))
  })
})

describe('typing 0 for a distance', () => {
  function refusal(kind: string, a: string, b: string, value: string) {
    const captured: { current: DialogState | null } = { current: null }
    setSketchCallback('openDialog', (state) => { captured.current = state })
    setSketchCallback('getDoc', () => ({
      version: 1, kind: 'part',
      features: [{
        id: 'sk1', kind: 'sketch',
        entities: [
          { id: 'l', kind: 'line' }, { id: 'm', kind: 'line' }, { id: 'p', kind: 'point' },
          { id: 'c', kind: 'circle' }, { id: 'r', kind: 'arc' },
        ],
        constraints: [{ id: 'd', kind, a, b, value: 5 }],
      }],
    }) as unknown as PartDoc)
    openDimensionEditor({
      featureId: 'sk1', cid: 'd', clientPos: [0, 0], value: 5, kind, label: 'Distance', quantity: 'length',
    })
    return captured.current!.validate!(value)
  }

  it.each([
    ['point_distance', '$p', '$lend', /coincident constraint between the two points/],
    ['point_distance', '$p', '$c', /coincident constraint between the point and the circle or arc/],
    ['point_distance', '$r', '$p', /coincident constraint between the point and the circle or arc/],
    ['point_distance', '$c', '$r', /tangent constraint between the two circles or arcs/],
    ['line_distance', '$l', '$c', /tangent constraint between the line and the circle or arc/],
  ])('%s of %s and %s names the constraint that touches', (kind, a, b, hint) => {
    expect(refusal(kind, a, b, '0')).toMatch(hint)
    expect(refusal(kind, a, b, '2')).toBeNull()
    expect(refusal(kind, a, b, '-2')).not.toMatch(hint)
  })

  it('keeps the plain bound between two lines', () => {
    expect(refusal('line_distance', '$l', '$m', '0')).not.toMatch(/tangent|coincident/)
  })
})
