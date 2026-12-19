import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ContextMenuDialog from '@/components/dialogs/ContextMenuDialog'
import { useSketchUiStore } from '@/stores/sketchEditorStore'
import { useEditorState } from '@/hooks/useEditorState'
import { registerCommand, clearAllHandlers, dispatchKey } from '@/hooks/commandRegistry'
import { modalOwnsEscape, resetModalEscape } from '@/utils/core/modalEscape'
import { iconMaskSrc } from '@/components/shared/iconMask'

describe('ContextMenuDialog validation', () => {
  beforeEach(() => {
    useSketchUiStore.setState({
    pendingDialog: null,
  })
  })

  function openWith(onConfirm: (v: string) => void) {
    useSketchUiStore.setState({
    pendingDialog: {
        position: [0, 0],
        label: 'Dimension value',
        defaultValue: '10',
        validate: (v) => (parseFloat(v) > 0 ? null : 'Must be greater than 0'),
        onConfirm,
      },
  })
  }

  it('rejects invalid input: keeps dialog open, turns the box red, does not confirm', () => {
    const onConfirm = vi.fn()
    openWith(onConfirm)
    render(<ContextMenuDialog />)

    const input = screen.getByDisplayValue('10') as HTMLInputElement
    fireEvent.change(input, { target: { value: '0' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onConfirm).not.toHaveBeenCalled()
    expect(useSketchUiStore.getState().pendingDialog).not.toBeNull()
    expect(input.className).toContain('feature-field-input--error')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input.title).toBe('Must be greater than 0')
    expect(input).toHaveAttribute('aria-description', 'Must be greater than 0')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('accepts valid input: confirms and closes', () => {
    const onConfirm = vi.fn()
    openWith(onConfirm)
    render(<ContextMenuDialog />)

    const input = screen.getByDisplayValue('10') as HTMLInputElement
    fireEvent.change(input, { target: { value: '25' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    expect(onConfirm).toHaveBeenCalledWith('25')
    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
  })

  it('clears the error once the user edits the input', () => {
    openWith(vi.fn())
    render(<ContextMenuDialog />)

    const input = screen.getByDisplayValue('10') as HTMLInputElement
    fireEvent.change(input, { target: { value: '-1' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.className).toContain('feature-field-input--error')
    expect(input).toHaveAttribute('aria-invalid', 'true')

    fireEvent.change(input, { target: { value: '3' } })
    expect(input.className).not.toContain('feature-field-input--error')
    expect(input).toHaveAttribute('aria-invalid', 'false')
    expect(input).not.toHaveAttribute('title')
    expect(input).not.toHaveAttribute('aria-description')
  })

  it('renders the extra action (Flip side) and runs it without validation, then closes', () => {
    const onConfirm = vi.fn()
    const onFlip = vi.fn()
    useSketchUiStore.setState({
    pendingDialog: {
        position: [0, 0],
        label: 'Dimension value',
        defaultValue: '10',
        validate: () => 'always invalid',  // proves the flip path skips validation
        onConfirm,
        extraAction: { label: 'Flip side', onClick: onFlip },
      },
  })
    render(<ContextMenuDialog />)

    // Without an icon the action stays a text button.
    const flip = screen.getByRole('button', { name: 'Flip side' })
    expect(flip).toHaveClass('feature-neutral-btn--text')
    expect(flip.querySelector('.icon')).toBeNull()
    fireEvent.click(screen.getByText('Flip side'))

    expect(onFlip).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
  })

  it('omits the extra action button when none is provided', () => {
    openWith(vi.fn())
    render(<ContextMenuDialog />)
    expect(screen.queryByText('Flip side')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Flip side' })).toBeNull()
  })

  it('renders an extra action with an icon as an icon-only button named by its label', () => {
    const onConfirm = vi.fn()
    const onFlip = vi.fn()
    useSketchUiStore.setState({
      pendingDialog: {
        position: [0, 0],
        label: 'dimension',
        defaultValue: '10',
        quantity: 'length',
        onConfirm,
        extraAction: { label: 'Flip side', onClick: onFlip, icon: '/icons/dimension-flip.svg' },
      },
    })
    render(<ContextMenuDialog />)

    const flip = screen.getByRole('button', { name: 'Flip side' })
    expect(flip).toHaveClass('feature-neutral-btn')
    expect(flip).not.toHaveClass('feature-neutral-btn--text')
    expect(flip.getAttribute('title')).toBe('Flip side')
    expect(iconMaskSrc(flip.querySelector('.icon'))).toBe('/icons/dimension-flip.svg')
    // No visible words: the name comes from the icon's label alone.
    expect(screen.queryByText('Flip side')).toBeNull()
    // It sits with the value it flips, so OK/Cancel stay the row's last pair.
    const row = document.querySelector('.context-menu-dialog')!
    const buttons = Array.from(row.querySelectorAll('button'))
    expect(buttons.at(-2)).toHaveClass('feature-ok-btn')
    expect(buttons.at(-1)).toHaveClass('feature-cancel-btn')
    expect(screen.getByRole('textbox').closest('.field-unit-box')!.nextElementSibling).toBe(flip)

    fireEvent.click(flip)
    expect(onFlip).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
  })

  it('docks the toggle hint as a red notice card under the row, not inside it', () => {
    const hint = 'Already set by the existing constraints; this dimension can only measure.'
    useSketchUiStore.setState({
      pendingDialog: {
        position: [0, 0],
        label: 'angle',
        defaultValue: '73.74',
        quantity: 'angle',
        onConfirm: vi.fn(),
        toggle: { label: 'Driven', value: true, locked: true, hint, onChange: vi.fn() },
      },
    })
    render(<ContextMenuDialog />)

    const row = document.querySelector('.context-menu-dialog')!
    const notice = document.querySelector('.feature-status-panel')!
    expect(notice).toHaveClass('feature-status-panel--error')
    expect(notice).toHaveClass('glass-panel')
    expect(notice.textContent).toBe(hint)
    expect(notice.querySelector('.feature-status-icon--error')).not.toBeNull()
    // A sibling after the row inside the one positioned stack.
    expect(row.nextElementSibling).toBe(notice)
    expect(notice.parentElement).toHaveClass('context-menu-dialog-stack')
    expect(row.textContent).not.toContain(hint)
    expect(document.querySelector('.context-menu-toggle-hint')).toBeNull()
  })

  it('renders no notice card when the toggle has no hint, or there is no toggle', () => {
    useSketchUiStore.setState({
      pendingDialog: {
        position: [0, 0],
        label: 'dimension',
        defaultValue: '10',
        onConfirm: vi.fn(),
        toggle: { label: 'Driven', value: false, onChange: () => true },
      },
    })
    const first = render(<ContextMenuDialog />)
    expect(document.querySelector('.feature-status-panel')).toBeNull()
    first.unmount()

    openWith(vi.fn())
    render(<ContextMenuDialog />)
    expect(document.querySelector('.feature-status-panel')).toBeNull()
  })

  it('renders the driven toggle, shows its hint, and lets an unlocked switch call back', () => {
    const onChange = vi.fn(() => true)
    useSketchUiStore.setState({
      pendingDialog: {
        position: [0, 0],
        label: 'dimension',
        defaultValue: '10',
        quantity: 'length',
        onConfirm: vi.fn(),
        toggle: {
          label: 'Driven', value: false, hint: 'Only measures; does not constrain.',
          onChange,
        },
      },
    })
    render(<ContextMenuDialog />)

    const toggle = screen.getByRole('switch', { name: 'Driven' })
    expect(toggle).not.toBeChecked()
    expect(toggle.closest('label')?.getAttribute('title')).toBe('Only measures; does not constrain.')
    expect(screen.getByText('Only measures; does not constrain.').closest('.feature-status-panel')).not.toBeNull()
    const input = screen.getByRole('textbox') as HTMLInputElement
    expect(input.readOnly).toBe(false)

    fireEvent.click(toggle)
    expect(onChange).toHaveBeenCalledWith(true)
    expect(screen.getByRole('switch', { name: 'Driven' })).toBeChecked()
    expect((screen.getByRole('textbox') as HTMLInputElement).readOnly).toBe(true)
  })

  it('turning the toggle on restores the measured value after a typed edit', () => {
    const onConfirm = vi.fn()
    useSketchUiStore.setState({
      pendingDialog: {
        position: [0, 0],
        label: 'dimension',
        defaultValue: '10',
        quantity: 'length',
        onConfirm,
        toggle: { label: 'Driven', value: false, onChange: () => true },
      },
    })
    render(<ContextMenuDialog />)

    const input = screen.getByRole('textbox') as HTMLInputElement
    fireEvent.change(input, { target: { value: '25' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Driven' }))

    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('10')
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(onConfirm).toHaveBeenCalledWith('10')
  })

  it('a locked driven toggle cannot be changed and its value box is read-only', () => {
    const onChange = vi.fn()
    useSketchUiStore.setState({
      pendingDialog: {
        position: [0, 0],
        label: 'dimension',
        defaultValue: '73.74',
        quantity: 'angle',
        onConfirm: vi.fn(),
        toggle: {
          label: 'Driven', value: true, locked: true,
          hint: 'Already set by the existing constraints; this dimension can only measure.',
          onChange,
        },
      },
    })
    render(<ContextMenuDialog />)

    const toggle = screen.getByRole('switch', { name: 'Driven' })
    expect(toggle).toBeChecked()
    expect(toggle).toBeDisabled()
    expect(screen.getByText(/this dimension can only measure/)).toBeInTheDocument()
    expect((screen.getByRole('textbox') as HTMLInputElement).readOnly).toBe(true)
    fireEvent.click(toggle)
    expect(onChange).not.toHaveBeenCalled()

    // A read-only measured box confirms without validation: a measured angle
    // of 0 is legal even though the driving value rule refuses it.
    const onConfirm = vi.fn()
    act(() => {
      useSketchUiStore.setState({ pendingDialog: { ...useSketchUiStore.getState().pendingDialog!, onConfirm, validate: () => 'never valid' } })
    })
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(onConfirm).toHaveBeenCalledWith('73.74')
  })

  it('shows the quantity unit inside the box and says it in the accessible name', () => {
    // The freshly placed dimension's prompt carries a quantity, so it reads like
    // the double-click editor: the unit sits in the box and the input's name
    // spells it out.
    useSketchUiStore.setState({
    pendingDialog: {
        position: [0, 0],
        label: 'Dimension value',
        defaultValue: '12.5',
        quantity: 'length',
        onConfirm: vi.fn(),
      },
  })
    const { unmount } = render(<ContextMenuDialog />)
    const lengthInput = screen.getByRole('textbox', { name: 'Dimension value, millimetres' })
    expect(lengthInput.closest('.field-unit-box')?.querySelector('.field-unit')?.textContent).toBe('mm')
    unmount()

    useSketchUiStore.setState({
    pendingDialog: {
        position: [0, 0],
        label: 'Dimension value',
        defaultValue: '45',
        quantity: 'angle',
        onConfirm: vi.fn(),
      },
  })
    render(<ContextMenuDialog />)
    const angleInput = screen.getByRole('textbox', { name: 'Dimension value, degrees' })
    expect(angleInput.closest('.field-unit-box')?.querySelector('.field-unit')?.textContent).toBe('deg')
  })
})

// The value dialog is not built on the Dialog shell, so it used to be the one
// surface that never claimed the modal stand-down. Its number input hides the
// hole (dispatchKey ignores editable targets), so the bug only surfaced once
// focus moved to a button: Ctrl+Z then ran the document undo, which committed
// the pending work, tore the editor state down and nulled pendingDialog, so the
// dialog vanished mid-gesture with onCancel never called and the typed value
// lost.
describe('ContextMenuDialog claims the modal stand-down', () => {  beforeEach(() => {
    clearAllHandlers()
    resetModalEscape()
    // A still-mounted dialog from the previous test subscribes to the store, so
    // the reset has to land inside act.
    act(() => { useSketchUiStore.setState({
    pendingDialog: null,
  }) })
  })

  afterEach(() => {
    clearAllHandlers()
    resetModalEscape()
    act(() => { useSketchUiStore.setState({
    pendingDialog: null,
  }) })
  })

  function openDialog(onConfirm: (v: string) => void = vi.fn(), onCancel: () => void = vi.fn()) {
    act(() => {
      useSketchUiStore.setState({
    pendingDialog: {
          position: [0, 0],
          label: 'Dimension value',
          defaultValue: '10',
          onConfirm,
          onCancel,
        },
  })
    })
  }

  // Same order as production: the global dispatcher is on window long before any
  // dialog mounts, so listener order alone can never protect the editor.
  function attachDispatch(): () => void {
    window.addEventListener('keydown', dispatchKey)
    return () => window.removeEventListener('keydown', dispatchKey)
  }

  it('holds the claim while it is open and drops it on unmount', () => {
    openDialog()
    const view = render(<ContextMenuDialog />)
    expect(modalOwnsEscape()).toBe(true)
    view.unmount()
    expect(modalOwnsEscape()).toBe(false)
  })

  it('a ctrl+z from a dialog button leaves the dialog and its value alone', () => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    const undo = vi.fn()
    openDialog(onConfirm, onCancel)
    registerCommand('undo', undo)
    const detach = attachDispatch()

    render(<ContextMenuDialog />)
    // Focus on a button is where dispatchKey stops seeing an editable target.
    const ok = screen.getByRole('button', { name: 'OK' })
    ok.focus()
    fireEvent.keyDown(ok, { key: 'z', ctrlKey: true })
    detach()

    expect(undo).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expect(onConfirm).not.toHaveBeenCalled()
    expect(useSketchUiStore.getState().pendingDialog).not.toBeNull()
  })

  it('a Delete from a dialog button stands down as well', () => {
    const onCancel = vi.fn()
    const del = vi.fn()
    openDialog(vi.fn(), onCancel)
    registerCommand('delete_selected', del)
    const detach = attachDispatch()

    render(<ContextMenuDialog />)
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    cancel.focus()
    fireEvent.keyDown(cancel, { key: 'Delete' })
    detach()

    expect(del).not.toHaveBeenCalled()
    expect(onCancel).not.toHaveBeenCalled()
    expect(useSketchUiStore.getState().pendingDialog).not.toBeNull()
  })

  it('Escape still cancels the dialog through its own listener, not the dispatcher', () => {
    const onCancel = vi.fn()
    openDialog(vi.fn(), onCancel)
    const detach = attachDispatch()

    render(<ContextMenuDialog />)
    fireEvent.keyDown(window, { key: 'Escape' })
    detach()

    expect(onCancel).toHaveBeenCalledOnce()
    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
  })

  // The negative control: without the dialog on screen the very same keystroke
  // reaches the document, so the assertions above are not vacuous.
  it('once closed, the same ctrl+z from the body reaches the document undo', () => {
    const undo = vi.fn()
    openDialog()
    registerCommand('undo', undo)
    const view = render(<ContextMenuDialog />)
    view.unmount()
    const detach = attachDispatch()

    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true })
    detach()

    expect(undo).toHaveBeenCalledOnce()
  })
})

describe('ContextMenuDialog wheel step', () => {
  beforeEach(() => {
    act(() => { useSketchUiStore.setState({ pendingDialog: null }) })
  })

  afterEach(() => {
    act(() => { useSketchUiStore.setState({ pendingDialog: null }) })
  })

  // The real app order: ContextMenuDialog is mounted while no dialog is pending,
  // so its input appears only on a later render when the store opens a dialog.
  function renderThenOpen(over: Record<string, unknown> = {}) {
    const onConfirm = vi.fn()
    render(<ContextMenuDialog />)
    expect(screen.queryByRole('textbox')).toBeNull()
    act(() => {
      useSketchUiStore.setState({
        pendingDialog: {
          position: [0, 0],
          label: 'Dimension value',
          defaultValue: '10',
          quantity: 'length',
          validate: (v) => (Number(v) > 0 ? null : 'Must be greater than 0'),
          onConfirm,
          ...over,
        },
      })
    })
    return onConfirm
  }

  it('steps the value on wheel and confirms the stepped value', () => {
    const onConfirm = renderThenOpen()
    const input = screen.getByRole('textbox') as HTMLInputElement

    fireEvent.wheel(input, { deltaY: -100 })

    expect(input.value).toBe('11')
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(onConfirm).toHaveBeenCalledWith('11')
    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
  })

  it('clears a showing refusal line when the wheel steps the value', () => {
    const onConfirm = renderThenOpen({
      validate: (v: string) => (v === '11' ? null : 'Must be greater than 0'),
    })
    const input = screen.getByRole('textbox') as HTMLInputElement

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.className).toContain('feature-field-input--error')

    fireEvent.wheel(input, { deltaY: -100 })

    expect(input.value).toBe('11')
    expect(input.className).not.toContain('feature-field-input--error')
    expect(input).toHaveAttribute('aria-invalid', 'false')
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(onConfirm).toHaveBeenCalledWith('11')
  })

  it('does not step a dimension once the Driven toggle is on', () => {
    const onConfirm = renderThenOpen({
      toggle: { label: 'Driven', value: false, onChange: () => true },
    })
    const input = screen.getByRole('textbox') as HTMLInputElement

    fireEvent.wheel(input, { deltaY: -100 })
    expect(input.value).toBe('11')

    fireEvent.click(screen.getByRole('switch', { name: 'Driven' }))
    expect(input.readOnly).toBe(true)
    expect(input.value).toBe('10')

    fireEvent.wheel(input, { deltaY: -100 })
    expect(input.value).toBe('10')
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(onConfirm).toHaveBeenCalledWith('10')
  })
})

// A caller with onPreview sees every draft its validate accepts while the box
// is still open, so the sketch can re-solve as the user types.
describe('ContextMenuDialog live preview', () => {
  beforeEach(() => {
    act(() => {
      useEditorState.setState({ editingFeatureId: null })
      useSketchUiStore.setState({ pendingDialog: null })
    })
  })

  afterEach(() => {
    act(() => {
      useEditorState.setState({ editingFeatureId: null })
      useSketchUiStore.setState({ pendingDialog: null })
    })
  })

  function openWithPreview(over: Record<string, unknown> = {}) {
    const onPreview = vi.fn()
    const onConfirm = vi.fn()
    render(<ContextMenuDialog />)
    act(() => {
      useSketchUiStore.setState({
        pendingDialog: {
          position: [0, 0],
          label: 'Length',
          defaultValue: '18',
          quantity: 'length',
          validate: (v) => (/^\d+(\.\d+)?$/.test(v) && Number(v) > 0 ? null : 'Must be greater than 0'),
          onConfirm,
          onPreview,
          ...over,
        },
      })
    })
    return { onPreview, onConfirm, input: screen.getByRole('textbox') as HTMLInputElement }
  }

  it('previews each valid draft once per change', () => {
    const { onPreview, input } = openWithPreview()
    fireEvent.change(input, { target: { value: '1' } })
    fireEvent.change(input, { target: { value: '14' } })
    expect(onPreview.mock.calls).toEqual([['1'], ['14']])
  })

  it('never previews a refused draft and shows no refusal until confirm', () => {
    const { onPreview, onConfirm, input } = openWithPreview()
    for (const draft of ['', '-', 'abc']) {
      fireEvent.change(input, { target: { value: draft } })
      expect(input.className).not.toContain('feature-field-input--error')
      expect(input).toHaveAttribute('aria-invalid', 'false')
    }
    expect(onPreview).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onConfirm).not.toHaveBeenCalled()
    expect(input.className).toContain('feature-field-input--error')
  })

  it('previews a wheel step with the stepped text', () => {
    const { onPreview, input } = openWithPreview()
    fireEvent.wheel(input, { deltaY: -100 })
    expect(input.value).toBe('19')
    expect(onPreview).toHaveBeenCalledWith('19')
  })

  it('previews nothing from a read-only box, typed or stepped', () => {
    const { onPreview, input } = openWithPreview({ readOnly: true })
    fireEvent.wheel(input, { deltaY: -100 })
    fireEvent.change(input, { target: { value: '14' } })
    expect(onPreview).not.toHaveBeenCalled()
  })

  it('previews nothing once the Driven toggle is on', () => {
    const { onPreview, input } = openWithPreview({
      toggle: { label: 'Driven', value: false, onChange: () => true },
    })
    fireEvent.click(screen.getByRole('switch', { name: 'Driven' }))
    fireEvent.change(input, { target: { value: '14' } })
    expect(onPreview).not.toHaveBeenCalled()
  })

  it('previews nothing once the owning edit has moved on', () => {
    const onPreview = vi.fn()
    act(() => {
      useEditorState.setState({ editingFeatureId: 'sk1' })
      useSketchUiStore.getState().openDialog({
        position: [0, 0],
        label: 'Length',
        defaultValue: '18',
        onConfirm: vi.fn(),
        onPreview,
      })
    })
    render(<ContextMenuDialog />)
    const input = screen.getByRole('textbox') as HTMLInputElement
    // A change queued against the pre-exit render still meets the live-owner
    // guard inside the handler.
    const key = Object.getOwnPropertyNames(input).find(k => k.startsWith('__reactProps'))
    if (!key) throw new Error('input carries no React props')
    const staleChange = (input as unknown as Record<string, Record<string, (e: unknown) => void>>)[key].onChange
    act(() => { useEditorState.setState({ editingFeatureId: 'f1' }) })
    act(() => { staleChange({ target: { value: '14' } }) })
    expect(onPreview).not.toHaveBeenCalled()
  })
})

// The value dialog belongs to the edit it opened in. An exit that does not go
// through the store's teardown must still hide it and make confirm unreachable.
describe('ContextMenuDialog closes when its owning edit ends', () => {
  beforeEach(() => {
    act(() => {
      useEditorState.setState({ editingFeatureId: null })
      useSketchUiStore.setState({ pendingDialog: null })
    })
  })

  afterEach(() => {
    act(() => {
      useEditorState.setState({ editingFeatureId: null })
      useSketchUiStore.setState({ pendingDialog: null })
    })
  })

  function reactHandler(element: Element, prop: string): (...args: unknown[]) => void {
    const key = Object.getOwnPropertyNames(element).find(k => k.startsWith('__reactProps'))
    if (!key) throw new Error('element carries no React props')
    const handler = (element as unknown as Record<string, Record<string, unknown>>)[key][prop]
    if (typeof handler !== 'function') throw new Error(`element has no ${prop} handler`)
    return handler as (...args: unknown[]) => void
  }

  it('renders nothing, closes, and refuses confirm when the edit id leaves the owner', () => {
    const onConfirm = vi.fn()
    act(() => {
      useEditorState.setState({ editingFeatureId: 'sk1' })
      useSketchUiStore.getState().openDialog({
        position: [0, 0],
        label: 'Dimension value',
        defaultValue: '10',
        onConfirm,
      })
    })
    render(<ContextMenuDialog />)
    expect(screen.getByRole('button', { name: 'OK' })).toBeInTheDocument()
    const staleConfirm = reactHandler(screen.getByRole('button', { name: 'OK' }), 'onClick')

    act(() => { useEditorState.setState({ editingFeatureId: null }) })

    expect(screen.queryByRole('button', { name: 'OK' })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
    // The live-owner guard inside the handler still refuses a click that was
    // queued against the pre-exit render.
    act(() => { staleConfirm() })
    expect(onConfirm).not.toHaveBeenCalled()
  })

  it('refuses a stale cancel and driven toggle click after the edit ends', () => {
    const onCancel = vi.fn()
    const onToggle = vi.fn(() => true)
    act(() => {
      useEditorState.setState({ editingFeatureId: 'sk1' })
      useSketchUiStore.getState().openDialog({
        position: [0, 0],
        label: 'Dimension value',
        defaultValue: '10',
        onConfirm: vi.fn(),
        onCancel,
        toggle: { label: 'Driven', value: false, onChange: onToggle },
      })
    })
    render(<ContextMenuDialog />)
    const staleCancel = reactHandler(screen.getByRole('button', { name: 'Cancel' }), 'onClick')
    const staleToggle = reactHandler(screen.getByRole('switch', { name: 'Driven' }), 'onClick')

    act(() => { useEditorState.setState({ editingFeatureId: null }) })

    act(() => {
      staleCancel()
      staleToggle({ stopPropagation: () => {} })
    })
    expect(onCancel).not.toHaveBeenCalled()
    expect(onToggle).not.toHaveBeenCalled()
  })

  it('also closes when the open edit switches to another feature', () => {
    const onConfirm = vi.fn()
    act(() => {
      useEditorState.setState({ editingFeatureId: 'sk1' })
      useSketchUiStore.getState().openDialog({
        position: [0, 0],
        label: 'Dimension value',
        defaultValue: '10',
        onConfirm,
      })
    })
    render(<ContextMenuDialog />)

    act(() => { useEditorState.setState({ editingFeatureId: 'f1' }) })

    expect(screen.queryByRole('textbox')).toBeNull()
    expect(useSketchUiStore.getState().pendingDialog).toBeNull()
  })

  it('keeps a dialog owned by the live edit open', () => {
    act(() => {
      useEditorState.setState({ editingFeatureId: 'sk1' })
      useSketchUiStore.getState().openDialog({
        position: [0, 0],
        label: 'Dimension value',
        defaultValue: '10',
        onConfirm: vi.fn(),
      })
    })
    render(<ContextMenuDialog />)

    expect(useSketchUiStore.getState().pendingDialog).not.toBeNull()
    expect(screen.getByDisplayValue('10')).toBeInTheDocument()
  })
})

// The dialog takes the feature card's look: the same frost surface and verdict
// buttons, the card's field label, and a leading glyph the caller resolves.
// jsdom applies no stylesheet, so the sizing rules are read from the files.
describe('ContextMenuDialog looks like the sketch property card', () => {
  const css = (file: string) => readFileSync(join(__dirname, file), 'utf8')

  beforeEach(() => {
    act(() => { useSketchUiStore.setState({ pendingDialog: null }) })
  })

  function open(over: Record<string, unknown> = {}) {
    act(() => {
      useSketchUiStore.setState({
        pendingDialog: {
          position: [0, 0],
          label: 'dimension',
          defaultValue: '2.45969',
          quantity: 'length',
          onConfirm: vi.fn(),
          ...over,
        },
      })
    })
  }

  it('carries the shared frost surface and verdict buttons', () => {
    open()
    render(<ContextMenuDialog />)

    const root = document.querySelector('.context-menu-dialog')!
    expect(root).toHaveClass('glass-panel')
    expect(screen.getByRole('button', { name: 'OK' })).toHaveClass('feature-ok-btn')
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveClass('feature-cancel-btn')
  })

  it('renders the state icon as the leading glyph, and none when absent', () => {
    open({ icon: '/icons/dimension-angle.svg' })
    const withIcon = render(<ContextMenuDialog />)
    const img = document.querySelector('.context-menu-dialog .icon.feature-icon')
    expect(img).not.toBeNull()
    expect(iconMaskSrc(img)).toBe('/icons/dimension-angle.svg')
    withIcon.unmount()

    open()
    render(<ContextMenuDialog />)
    expect(document.querySelector('.context-menu-dialog .icon.feature-icon')).toBeNull()
  })

  it('accepts an expression: a text box, not a number spinner', () => {
    open()
    render(<ContextMenuDialog />)
    const input = screen.getByRole('textbox', { name: 'dimension, millimetres' }) as HTMLInputElement
    expect(input.getAttribute('inputmode')).toBe('decimal')
    fireEvent.change(input, { target: { value: '2*w' } })
    expect(input.value).toBe('2*w')
  })

  it('flips left at the right edge instead of pushing OK off screen', () => {
    act(() => {
      useSketchUiStore.setState({
        pendingDialog: {
          position: [980, 20],
          label: 'dimension',
          defaultValue: '10',
          quantity: 'length',
          onConfirm: vi.fn(),
        },
      })
    })
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 300, bottom: 40, width: 300, height: 40,
      toJSON: () => ({}),
    } as DOMRect)
    try {
      render(<ContextMenuDialog />)
      // The stack is what is positioned, so the row and its notice move as one.
      const root = document.querySelector('.context-menu-dialog-stack') as HTMLElement
      // The anchor is 980 + 12 = 992 and the measured stack is 300 wide; the
      // window is 1024, so it flips to 992 - 300 = 692.
      expect(root.style.left).toBe('692px')
      expect(root.style.top).toBe('28px')
    } finally {
      rect.mockRestore()
    }
  })

  it('sizes the input for -12345.12345 with the unit suffix reserved', () => {
    // The widest formatted default is `-12345.12345`, twelve characters; in
    // Roboto 1ch is one tabular digit, so 14ch holds it with two to spare, and
    // the extra 34px is the input's left padding plus the unit slot's right
    // padding.
    const dialogCss = css('../ContextMenuDialog.css')
    const inputRule = /\.context-menu-dialog \.context-menu-input\s*\{([^}]*)\}/.exec(dialogCss)![1]
    expect(inputRule).toMatch(/min-width:\s*calc\(14ch \+ 34px\)/)
    expect(inputRule).toMatch(/width:\s*calc\(14ch \+ 34px\)/)
    // The input inherits the shared sans face (global `input { font-family:
    // inherit }`) and pins tabular numerals for the fixed-width column.
    expect(inputRule).not.toMatch(/font-family/)
    expect(inputRule).not.toMatch(/monospace/)
    expect(inputRule).toMatch(/font-variant-numeric:\s*tabular-nums/)
    // The fill is the shared field's well, not the old pink tint of its own.
    expect(inputRule).not.toMatch(/background/)

    // The suffix's own reservation is the shared UnitBox rule: a box with a
    // unit keeps a 30px right padding, so the digits never run under `mm`.
    const glassCss = css('../../layout/Glass.css')
    const unitRule = /\.field-unit-box--with-unit > input\s*\{([^}]*)\}/.exec(glassCss)![1]
    expect(unitRule).toMatch(/padding-right:\s*var\(--field-unit-slot\)/)
    expect(glassCss).toMatch(/--field-unit-slot:\s*30px/)

    open()
    render(<ContextMenuDialog />)
    const input = screen.getByRole('textbox', { name: 'dimension, millimetres' })
    expect(input).toHaveClass('feature-field-input')
    expect(input.closest('.field-unit-box')).toHaveClass('field-unit-box--with-unit')
  })
})

describe('ContextMenuDialog name box', () => {
  beforeEach(() => {
    act(() => { useSketchUiStore.setState({ pendingDialog: null }) })
  })
  afterEach(() => {
    act(() => { useSketchUiStore.setState({ pendingDialog: null }) })
  })

  it('refuses an invalid name border-only and confirms value plus name', () => {
    const onConfirm = vi.fn()
    render(<ContextMenuDialog />)
    act(() => {
      useSketchUiStore.setState({
        pendingDialog: {
          position: [0, 0], label: 'Length', defaultValue: '10', quantity: 'length',
          validate: (v: string) => (Number(v) > 0 ? null : 'Must be greater than 0'),
          name: {
            defaultValue: '',
            placeholder: 'name',
            validate: (value: string) => (value.includes('-') ? 'Name refused: invalid name' : null),
          },
          onConfirm,
        },
      })
    })
    const nameInput = screen.getByPlaceholderText('name') as HTMLInputElement
    fireEvent.change(nameInput, { target: { value: 'bad-name' } })
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(onConfirm).not.toHaveBeenCalled()
    expect(nameInput.className).toContain('feature-field-input--error')
    expect(nameInput.getAttribute('title')).toBe('Name refused: invalid name')
    expect(screen.queryByRole('alert')).toBeNull()

    fireEvent.change(nameInput, { target: { value: 'slot_len' } })
    expect(nameInput.className).not.toContain('feature-field-input--error')
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    expect(onConfirm).toHaveBeenCalledWith('10', 'slot_len')
  })
})

// The Viewport that mounts the dialog is an `isolation: isolate` stacking
// context, which painted the dialog under the floating edit card. The portal
// lifts it out; the pointer stop keeps the Viewport's handlers off it.
describe('ContextMenuDialog paints above the editor cards', () => {
  beforeEach(() => {
    act(() => {
      useSketchUiStore.setState({
        pendingDialog: { position: [0, 0], label: 'dimension', defaultValue: '10', onConfirm: vi.fn() },
      })
    })
  })

  it('renders its root as a child of document.body, not of the mounting tree', () => {
    const { container } = render(<div className="viewport-stand-in"><ContextMenuDialog /></div>)
    const root = document.querySelector('.context-menu-dialog-stack')!
    expect(root.parentElement).toBe(document.body)
    expect(container.querySelector('.context-menu-dialog')).toBeNull()
  })

  it('a pointer-down on the dialog does not reach the mounting pane', () => {
    const paneDown = vi.fn()
    render(<div onPointerDown={paneDown}><ContextMenuDialog /></div>)
    fireEvent.pointerDown(document.querySelector('.context-menu-dialog')!)
    fireEvent.pointerDown(screen.getByDisplayValue('10'))
    expect(paneDown).not.toHaveBeenCalled()
  })

  it('a press on the docked notice does not reach the mounting pane either', () => {
    act(() => {
      useSketchUiStore.setState({
        pendingDialog: {
          position: [0, 0], label: 'dimension', defaultValue: '10', onConfirm: vi.fn(),
          toggle: { label: 'Driven', value: true, locked: true, hint: 'Only measures.' },
        },
      })
    })
    const paneDown = vi.fn()
    const paneClick = vi.fn()
    render(<div onPointerDown={paneDown} onClick={paneClick}><ContextMenuDialog /></div>)
    const notice = document.querySelector('.feature-status-panel')!
    fireEvent.pointerDown(notice)
    fireEvent.click(notice)
    expect(paneDown).not.toHaveBeenCalled()
    expect(paneClick).not.toHaveBeenCalled()
  })
})
