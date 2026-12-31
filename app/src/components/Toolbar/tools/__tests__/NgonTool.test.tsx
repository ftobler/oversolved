import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, act, cleanup, createEvent } from '@testing-library/react'
import NgonTool from '@/components/Toolbar/tools/NgonTool'
import { TooltipLayer } from '@/components/shared/TooltipLayer'
import { useSketchUiStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { typeOver, visibleText } from '@/testing/typeNumberKeys'
import { initializeTools } from '@/tools'
import { clearAllHandlers, dispatchKey, registerCommand } from '@/hooks/commandRegistry'

// The side-count field used to write every keystroke straight into the store,
// whose 3..64 clamp then fed back into the controlled value: typing "12"
// produced 3 then 32, the whole 10..29 range was unreachable by keyboard and
// clearing snapped back to 6 mid-edit. These tests pin the draft contract in
// the popover: raw text is held in component state while focused, only commit
// paths write the store, and the toolbar row itself never grows a field.
describe('NgonTool side-count popover', () => {
  beforeAll(() => { initializeTools() })

  beforeEach(() => {
    clearAllHandlers()
    registerCommand('set_tool_ngon', () => { useEditorState.getState().setActiveTool('ngon') })
    useEditorState.setState({
      activeFeatureId: 'sk1',
      activeTool: 'ngon',
      modeStack: ['tool:ngon'],
      drawPoints: [],
      drawHover: null,
      drawSnapRefs: [],
      dimensionPicks: [],
      activePickField: null,
      normalSelection: new Set(),
    })
    useSketchUiStore.setState({ ngonSides: 6 })
  })

  afterEach(() => {
    clearAllHandlers()
    cleanup()
  })

  const button = () => screen.getByRole('button', { name: /^N-gon/ }) as HTMLButtonElement
  const input = () => screen.getByRole('spinbutton', { name: 'Number of sides' }) as HTMLInputElement
  const storeSides = () => useSketchUiStore.getState().ngonSides
  const dialog = () => screen.queryByRole('dialog', { name: 'N-gon sides' })

  function openPopover() {
    fireEvent.click(button())
    return input()
  }

  it('holds the draft while focused and commits 12 on Enter', () => {
    render(<NgonTool />)
    const box = openPopover()
    fireEvent.change(box, { target: { value: '1' } })
    // Mid-typing "1" must not hit the clamp (which would snap it to 3).
    expect(box.value).toBe('1')
    expect(storeSides()).toBe(6)
    fireEvent.change(box, { target: { value: '12' } })
    expect(storeSides()).toBe(6)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(storeSides()).toBe(12)
    expect(dialog()).toBeNull()
    // Reopening shows the committed value, not the consumed draft.
    expect(openPopover().value).toBe('12')
  })

  it('commits on blur without needing Enter', () => {
    render(<NgonTool />)
    const box = openPopover()
    fireEvent.change(box, { target: { value: '5' } })
    fireEvent.blur(box)
    expect(storeSides()).toBe(5)
    expect(box.value).toBe('5')
  })

  it('falls back to the clamp default when cleared and blurred', () => {
    useSketchUiStore.setState({ ngonSides: 12 })
    render(<NgonTool />)
    const box = openPopover()
    fireEvent.change(box, { target: { value: '' } })
    // Clearing alone must not rewrite the store mid-edit.
    expect(box.value).toBe('')
    expect(storeSides()).toBe(12)
    fireEvent.blur(box)
    // parseInt('') is NaN and the store's `|| 6` arm supplies the default.
    expect(storeSides()).toBe(6)
    expect(box.value).toBe('6')
  })

  it('clamps an out-of-range value on commit', () => {
    render(<NgonTool />)
    const box = openPopover()
    fireEvent.change(box, { target: { value: '99' } })
    expect(storeSides()).toBe(6)
    fireEvent.blur(box)
    expect(storeSides()).toBe(64)
    expect(box.value).toBe('64')
  })

  it('takes a number key by key and clamps it on Enter', () => {
    render(<NgonTool />)
    typeOver(openPopover(), '12')
    const box = input()
    expect(visibleText(box)).toBe('12')
    expect(storeSides()).toBe(6)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(storeSides()).toBe(12)
    // A second open starts from the committed value and clamps 99 on Enter.
    typeOver(openPopover(), '99')
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(storeSides()).toBe(64)
    expect(openPopover().value).toBe('64')
  })

  it('shows the committed count after a half-typed one is left', () => {
    render(<NgonTool />)
    const box = openPopover()
    typeOver(box, '1e')
    fireEvent.blur(box)
    expect(visibleText(box)).toBe(String(storeSides()))
  })

  it('arms and opens from the wall of the toolbar without adding a child to the row', () => {
    useEditorState.setState({ activeTool: null, modeStack: [] })
    const { container } = render(
      <div className="editor-toolbar">
        <NgonTool />
      </div>,
    )
    const toolbar = container.querySelector('.editor-toolbar') as HTMLElement
    const before = [...toolbar.children]
    expect(before).toHaveLength(1)

    fireEvent.click(button())
    expect(useEditorState.getState().activeTool).toBe('ngon')
    expect(toolbar.querySelector('input')).toBeNull()
    expect([...toolbar.children]).toEqual(before)
    const popover = dialog()
    expect(popover).not.toBeNull()
    expect(popover!.parentElement).toBe(document.body)
    expect(button().getAttribute('aria-haspopup')).toBe('dialog')
    expect(button().getAttribute('aria-expanded')).toBe('true')
    expect(input()).toBeInTheDocument()
  })

  it('closes on a second click without disarming the tool or dropping the gesture', () => {
    useEditorState.setState({ activeTool: null, modeStack: [] })
    render(<NgonTool />)
    fireEvent.click(button())
    expect(useEditorState.getState().activeTool).toBe('ngon')
    act(() => { useEditorState.setState({ drawPoints: [[1, 2]] }) })

    fireEvent.click(button())
    expect(dialog()).toBeNull()
    expect(useEditorState.getState().activeTool).toBe('ngon')
    // set_tool_ngon clears drawPoints, so the armed re-click must not run it.
    expect(useEditorState.getState().drawPoints).toEqual([[1, 2]])
    expect(button().getAttribute('aria-expanded')).toBe('false')
  })

  it('closing with the button commits a typed draft and reopening shows it', () => {
    render(<NgonTool />)
    fireEvent.change(openPopover(), { target: { value: '8' } })
    fireEvent.click(button())
    expect(dialog()).toBeNull()
    expect(storeSides()).toBe(8)
    expect(openPopover().value).toBe('8')
  })

  it('closes and commits a typed draft when another tool is clicked', () => {
    render(
      <>
        <NgonTool />
        <button onClick={() => useEditorState.getState().setActiveTool('line')}>Line</button>
      </>,
    )
    fireEvent.change(openPopover(), { target: { value: '9' } })
    fireEvent.click(screen.getByRole('button', { name: 'Line' }))
    expect(dialog()).toBeNull()
    expect(useEditorState.getState().activeTool).toBe('line')
    expect(storeSides()).toBe(9)
  })

  it('closes and commits a typed draft when the active tool changes away', () => {
    render(<NgonTool />)
    fireEvent.change(openPopover(), { target: { value: '8' } })
    act(() => { useEditorState.getState().setActiveTool('line') })
    expect(dialog()).toBeNull()
    expect(storeSides()).toBe(8)
  })

  it('closes and commits a half-typed draft when the tool switches away', () => {
    useSketchUiStore.setState({ ngonSides: 12 })
    render(<NgonTool />)
    typeOver(openPopover(), '1e')
    expect(storeSides()).toBe(12)
    act(() => { useEditorState.getState().setActiveTool('line') })
    expect(dialog()).toBeNull()
    expect(storeSides()).toBe(6)
  })

  it('closes when the sketch is left', () => {
    render(<NgonTool />)
    fireEvent.change(openPopover(), { target: { value: '7' } })
    act(() => { useEditorState.getState().setActiveFeatureId(null) })
    expect(dialog()).toBeNull()
    expect(storeSides()).toBe(7)
  })

  it('does not write the store on mount while another tool is active', () => {
    useEditorState.setState({ activeTool: 'line', modeStack: ['tool:line'] })
    const writes = vi.fn()
    const unsubscribe = useSketchUiStore.subscribe(writes)
    try {
      render(<NgonTool />)
      expect(writes).not.toHaveBeenCalled()
      act(() => { useEditorState.setState({ activeTool: null, modeStack: [] }) })
      expect(writes).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it('opening focuses and selects the field; Enter commits, closes and returns focus', () => {
    useSketchUiStore.setState({ ngonSides: 6 })
    const select = vi.spyOn(HTMLInputElement.prototype, 'select')
    try {
      render(<NgonTool />)
      const box = openPopover()
      expect(document.activeElement).toBe(box)
      // A type=number box reports no selection range in jsdom, so pin the
      // select() call the opening effect makes on the focused field.
      expect(select).toHaveBeenCalledTimes(1)
      expect(select.mock.contexts[0]).toBe(box)
    } finally {
      select.mockRestore()
    }
    const box = input()

    fireEvent.change(box, { target: { value: '8' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(storeSides()).toBe(8)
    expect(dialog()).toBeNull()
    expect(document.activeElement).toBe(button())
  })

  it('Escape discards the draft, closes and returns focus to the button', () => {
    render(<NgonTool />)
    const box = openPopover()
    fireEvent.change(box, { target: { value: '99' } })
    fireEvent.keyDown(box, { key: 'Escape' })
    expect(dialog()).toBeNull()
    expect(storeSides()).toBe(6)
    expect(document.activeElement).toBe(button())
  })

  it('Escape closes the popover without reaching cancel_draw', () => {
    const cancel = vi.fn(() => { useEditorState.getState().setActiveTool(null) })
    registerCommand('cancel_draw', cancel)
    window.addEventListener('keydown', dispatchKey)
    try {
      render(<NgonTool />)
      openPopover()
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(dialog()).toBeNull()
      expect(cancel).not.toHaveBeenCalled()
      expect(useEditorState.getState().activeTool).toBe('ngon')
    } finally {
      window.removeEventListener('keydown', dispatchKey)
    }
  })

  it('an outside pointerdown commits the typed value before the canvas handler runs', () => {
    const canvas = document.createElement('div')
    canvas.tabIndex = -1
    document.body.appendChild(canvas)
    const seen: number[] = []
    const onCanvas = () => { seen.push(useSketchUiStore.getState().ngonSides) }
    canvas.addEventListener('pointerdown', onCanvas)
    try {
      render(<NgonTool />)
      fireEvent.change(openPopover(), { target: { value: '8' } })
      fireEvent.pointerDown(canvas)
      expect(dialog()).toBeNull()
      expect(storeSides()).toBe(8)
      expect(seen).toEqual([8])
    } finally {
      canvas.removeEventListener('pointerdown', onCanvas)
      canvas.remove()
    }
  })

  it('clears the box then outside closes through the blur rule to the default', () => {
    useSketchUiStore.setState({ ngonSides: 12 })
    render(<NgonTool />)
    const box = openPopover()
    fireEvent.change(box, { target: { value: '' } })
    expect(storeSides()).toBe(12)
    fireEvent.pointerDown(document.body)
    expect(dialog()).toBeNull()
    expect(storeSides()).toBe(6)
  })

  it('clamps 99 to 64 when closing outside', () => {
    render(<NgonTool />)
    fireEvent.change(openPopover(), { target: { value: '99' } })
    fireEvent.pointerDown(document.body)
    expect(dialog()).toBeNull()
    expect(storeSides()).toBe(64)
  })

  it('closes a half-typed box through the blur rule', () => {
    useSketchUiStore.setState({ ngonSides: 12 })
    render(<NgonTool />)
    const box = openPopover()
    typeOver(box, '1e')
    fireEvent.pointerDown(document.body)
    expect(dialog()).toBeNull()
    expect(storeSides()).toBe(6)
  })

  it('steps with the wheel and holds at the 3..64 bounds', () => {
    render(<NgonTool />)
    const box = openPopover()
    fireEvent.wheel(box, { deltaY: -100 })
    expect(storeSides()).toBe(7)

    act(() => { useSketchUiStore.setState({ ngonSides: 64 }) })
    fireEvent.wheel(input(), { deltaY: -100 })
    expect(storeSides()).toBe(64)

    act(() => { useSketchUiStore.setState({ ngonSides: 3 }) })
    fireEvent.wheel(input(), { deltaY: 100 })
    expect(storeSides()).toBe(3)
  })

  it('clicking the label or background keeps focus and leaks no pointerdown; Escape still closes', () => {
    render(<NgonTool />)
    const box = openPopover()
    const label = screen.getByText('Sides')
    const popover = dialog()!

    const leaked = vi.fn()
    document.addEventListener('pointerdown', leaked)
    try {
      const labelPress = createEvent.pointerDown(label)
      fireEvent(label, labelPress)
      expect(labelPress.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(box)

      const backgroundPress = createEvent.pointerDown(popover)
      fireEvent(popover, backgroundPress)
      expect(backgroundPress.defaultPrevented).toBe(true)
      expect(document.activeElement).toBe(box)
      expect(leaked).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('pointerdown', leaked)
    }

    fireEvent.keyDown(label, { key: 'Escape' })
    expect(dialog()).toBeNull()
  })

  it('drops the button title while open and restores it on close', () => {
    render(<NgonTool />)
    const title = 'N-gon, 6 sides (regular polygon)'
    expect(button().getAttribute('title')).toBe(title)
    openPopover()
    expect(button().hasAttribute('title')).toBe(false)
    expect(screen.getByRole('button', { name: title })).toBe(button())
    fireEvent.click(button())
    expect(button().getAttribute('title')).toBe(title)
  })

  it('shows no hover tooltip over the open popover and shows the normal label once closed', () => {
    vi.useFakeTimers()
    try {
      render(
        <>
          <TooltipLayer />
          <NgonTool />
        </>,
      )
      // Focus the button first so the layer has already stashed its title and
      // opened the label; opening then must drop that tip and not restore the
      // title when focus moves to the input.
      act(() => { button().focus() })
      expect(screen.getByRole('tooltip')).toBeInTheDocument()
      fireEvent.click(button())
      expect(dialog()).not.toBeNull()
      expect(button().hasAttribute('title')).toBe(false)
      fireEvent.pointerOver(button())
      act(() => { vi.advanceTimersByTime(500) })
      expect(screen.queryByRole('tooltip')).toBeNull()

      fireEvent.click(button())
      expect(dialog()).toBeNull()
      fireEvent.pointerOver(button())
      act(() => { vi.advanceTimersByTime(400) })
      expect(screen.getByRole('tooltip').textContent).toContain('N-gon, 6 sides')
    } finally {
      vi.useRealTimers()
    }
  })
})
