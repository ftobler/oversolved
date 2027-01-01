import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEvent, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import CommandPalette from '@/components/dialogs/CommandPalette'
import { CommandRegistryProvider } from '@/contexts/CommandRegistryContext'
import { SelectMenu } from '@/components/shared/SelectMenu'
import { Switch } from '@/components/shared/Switch'
import type { CommandName } from '@/utils/core/commandNames'
import {
  noParams,
  type CommandContext,
  type CommandTableView,
  type ErasedCommandSpec,
} from '@/utils/core/commandSpec'
import type { PaletteDialogAdapters } from '@/utils/core/commandPalette'
import {
  acquireModalEscape,
  modalOwnsEscape,
  resetModalEscape,
} from '@/utils/core/modalEscape'
import { okResult } from '@/session/result'

interface TestContext extends CommandContext {
  editor: 'part'
}

function spec(
  id: string,
  overrides: Partial<ErasedCommandSpec<TestContext>> = {},
): ErasedCommandSpec<TestContext> {
  return {
    id: id as CommandName,
    label: id,
    category: 'edit',
    params: noParams(),
    enabled: () => true,
    run: () => okResult(),
    undoable: false,
    ...overrides,
  }
}

interface SetupOptions {
  verdicts?: Record<string, true | string>
  execute?: (id: CommandName, rawParams?: unknown) => ReturnType<CommandTableView['execute']>
  adapters?: PaletteDialogAdapters
  extra?: ReactNode
}

function buildRegistry(
  specs: readonly ErasedCommandSpec<TestContext>[],
  verdicts: Record<string, true | string> = {},
  executeImpl?: SetupOptions['execute'],
) {
  const execute = vi.fn(executeImpl ?? (() => okResult()))
  const enabled = vi.fn((id: CommandName) => verdicts[id] ?? true)
  const registry = {
    has: (id: CommandName) => specs.some(item => item.id === id),
    enabled,
    execute,
    specs: () => specs,
    subscribe: () => () => {},
    revision: () => 0,
  } as unknown as CommandTableView
  return { registry, execute, enabled }
}

function setup(
  specs: readonly ErasedCommandSpec<TestContext>[],
  { verdicts = {}, execute: executeImpl, adapters = {}, extra }: SetupOptions = {},
) {
  const { registry, execute, enabled } = buildRegistry(specs, verdicts, executeImpl)
  const result = render(
    <CommandRegistryProvider value={registry}>
      <div id="opener" data-testid="opener" tabIndex={0}>opener</div>
      {extra}
      <CommandPalette dialogAdapters={adapters} />
    </CommandRegistryProvider>,
  )
  return { ...result, execute, enabled, registry }
}

const defaultSpecs = () => [
  spec('undo', { label: 'Undo', shortcut: 'ctrl+z', description: 'Take back the last step' }),
  spec('redo', { label: 'Redo', shortcut: 'ctrl+y' }),
  spec('add_extrude', { label: 'Add extrude', shortcut: 'e', category: 'features' }),
]

const optionLabels = () =>
  screen.getAllByRole('option').map(option => option.querySelector('.command-palette-label')?.textContent)

const activeLabel = () => {
  const input = screen.getByRole('combobox')
  const id = input.getAttribute('aria-activedescendant')
  if (id === null) return null
  return document.getElementById(id)?.querySelector('.command-palette-label')?.textContent ?? null
}

const openWithSpace = (target: Element = document.body) => {
  fireEvent.keyDown(target, { key: ' ' })
  return screen.getByRole('combobox')
}

function fireKeyAndCheckDefault(target: Element, key: string): boolean {
  const event = createEvent.keyDown(target, { key })
  fireEvent(target, event)
  return event.defaultPrevented
}

afterEach(() => {
  resetModalEscape()
})

describe('CommandPalette opener', () => {
  it('opens on Space at document.body, focuses its input and claims Escape', () => {
    setup(defaultSpecs())
    expect(screen.queryByRole('dialog')).toBeNull()

    const input = openWithSpace()

    expect(screen.getByRole('dialog')).toHaveAttribute('aria-modal', 'true')
    expect(input).toHaveFocus()
    expect(input).toHaveAttribute('aria-autocomplete', 'list')
    expect(optionLabels()).toEqual(['Undo', 'Redo', 'Add extrude'])
    expect(modalOwnsEscape()).toBe(true)
  })

  it('does not open on Space over interactive targets or with a modifier', () => {
    setup(defaultSpecs(), {
      extra: (
        <div>
          <button type="button"><span>Button</span></button>
          <ul role="listbox">
            <li role="option" tabIndex={0}><span>Tree row</span></li>
          </ul>
          <SelectMenu
            label="Choice"
            value="a"
            options={[{ value: 'a', label: 'A' }]}
            onChange={() => {}}
          />
          <input aria-label="Text" />
          <div role="slider" tabIndex={0} aria-label="Slider">slider</div>
          <Switch checked={false} onChange={() => {}} label="Toggle" />
        </div>
      ),
    })

    const targets: HTMLElement[] = [
      screen.getByRole('button', { name: 'Button' }),
      screen.getByRole('option', { name: 'Tree row' }),
      screen.getByRole('combobox', { name: 'Choice' }),
      screen.getByRole('textbox', { name: 'Text' }),
      screen.getByRole('slider', { name: 'Slider' }),
      screen.getByRole('switch', { name: 'Toggle' }),
    ]
    for (const target of targets) {
      target.focus()
      fireEvent.keyDown(target, { key: ' ' })
      expect(screen.queryByRole('dialog'), target.getAttribute('aria-label') ?? target.tagName).toBeNull()
    }
    fireEvent.keyDown(screen.getByRole('button', { name: 'Button' }).querySelector('span')!, { key: ' ' })
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.keyDown(document.body, { key: ' ', shiftKey: true })
    fireEvent.keyDown(document.body, { key: ' ', ctrlKey: true })
    fireEvent.keyDown(document.body, { key: ' ', metaKey: true })
    fireEvent.keyDown(document.body, { key: ' ', altKey: true })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('does not open while a repeat press arrives or while a modal claim is held', () => {
    setup(defaultSpecs())
    fireEvent.keyDown(document.body, { key: ' ', repeat: true })
    expect(screen.queryByRole('dialog')).toBeNull()

    const release = acquireModalEscape()
    fireEvent.keyDown(document.body, { key: ' ' })
    expect(screen.queryByRole('dialog')).toBeNull()
    release()
  })

  it('ignores IME composition, Unidentified keys and already-handled Space events', () => {
    setup(defaultSpecs())
    fireEvent.keyDown(document.body, { key: ' ', isComposing: true })
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.keyDown(document.body, { key: 'Unidentified' })
    expect(screen.queryByRole('dialog')).toBeNull()

    const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    event.preventDefault()
    fireEvent(document.body, event)
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.keyDown(document.body, { key: ' ' })
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('opens only one palette when two hosts are co-mounted', () => {
    const first = buildRegistry([spec('undo', { label: 'First palette' })])
    const second = buildRegistry([spec('redo', { label: 'Second palette' })])
    render(
      <>
        <CommandRegistryProvider value={first.registry}>
          <CommandPalette />
        </CommandRegistryProvider>
        <CommandRegistryProvider value={second.registry}>
          <CommandPalette />
        </CommandRegistryProvider>
      </>,
    )

    fireEvent.keyDown(document.body, { key: ' ' })

    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByText('First palette')).toBeInTheDocument()
    expect(screen.queryByText('Second palette')).toBeNull()

    fireEvent.keyDown(document.body, { key: ' ' })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
  })

  it('does not reset the query on another Space press while open', () => {
    setup(defaultSpecs())
    const input = openWithSpace()
    fireEvent.change(input, { target: { value: 'extrude' } })
    expect(optionLabels()).toEqual(['Add extrude'])

    fireEvent.keyDown(document.body, { key: ' ', repeat: true })
    fireEvent.keyDown(document.body, { key: ' ' })

    expect(input).toHaveValue('extrude')
    expect(optionLabels()).toEqual(['Add extrude'])
  })
})

describe('CommandPalette search and navigation', () => {
  it('filters rows as the query changes', () => {
    setup(defaultSpecs())
    const input = openWithSpace()
    fireEvent.change(input, { target: { value: 'extrude' } })
    expect(optionLabels()).toEqual(['Add extrude'])
    fireEvent.change(input, { target: { value: 'ctrl+z' } })
    expect(optionLabels()).toEqual(['Undo'])
    fireEvent.change(input, { target: { value: 'nothing' } })
    expect(screen.queryAllByRole('option')).toEqual([])
    fireEvent.change(input, { target: { value: '' } })
    expect(optionLabels()).toEqual(['Undo', 'Redo', 'Add extrude'])
  })

  it('moves with the arrows, wrapping and skipping disabled rows', () => {
    setup([
      spec('undo', { label: 'A' }),
      spec('redo', { label: 'B' }),
      spec('add_extrude', { label: 'C' }),
      spec('delete_selected', { label: 'D' }),
    ], { verdicts: { redo: 'not now' } })
    const input = openWithSpace()
    expect(activeLabel()).toBe('A')

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(activeLabel()).toBe('C')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(activeLabel()).toBe('D')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(activeLabel()).toBe('A')
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(activeLabel()).toBe('D')
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(activeLabel()).toBe('C')
    expect(screen.getByRole('option', { name: /B/ })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('option', { name: /B/ })).toHaveTextContent('not now')
  })

  it('lands Home and End on the first and last enabled rows', () => {
    setup([
      spec('undo', { label: 'First disabled' }),
      spec('redo', { label: 'First enabled' }),
      spec('add_extrude', { label: 'Last enabled' }),
      spec('delete_selected', { label: 'Last disabled' }),
    ], { verdicts: { undo: 'off', delete_selected: 'off' } })
    const input = openWithSpace()
    expect(activeLabel()).toBe('First enabled')

    fireEvent.keyDown(input, { key: 'End' })
    expect(activeLabel()).toBe('Last enabled')
    fireEvent.keyDown(input, { key: 'Home' })
    expect(activeLabel()).toBe('First enabled')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(activeLabel()).toBe('Last enabled')
  })

  it('resets the active row on query change and clears it when nothing is enabled', () => {
    setup([
      spec('undo', { label: 'Alpha' }),
      spec('redo', { label: 'Beta' }),
      spec('add_extrude', { label: 'Gamma' }),
    ], { verdicts: { redo: 'off' } })
    const input = openWithSpace()
    expect(activeLabel()).toBe('Alpha')

    fireEvent.change(input, { target: { value: 'beta' } })
    expect(activeLabel()).toBeNull()
    expect(input).not.toHaveAttribute('aria-activedescendant')

    fireEvent.change(input, { target: { value: '' } })
    expect(activeLabel()).toBe('Alpha')
  })

  it('sets the active row on hover only for enabled rows', () => {
    setup([
      spec('undo', { label: 'Enabled' }),
      spec('redo', { label: 'Disabled' }),
    ], { verdicts: { redo: 'off' } })
    openWithSpace()
    fireEvent.mouseEnter(screen.getByRole('option', { name: /Disabled/ }))
    expect(screen.getByRole('option', { name: /Enabled/ })).toHaveAttribute('aria-selected', 'true')
    fireEvent.mouseEnter(screen.getByRole('option', { name: /Enabled/ }))
    expect(screen.getByRole('option', { name: /Enabled/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('option', { name: /Enabled/ })).toHaveClass('is-active')
  })

  it('prevents the default for arrows, Enter and Tab in the input', () => {
    setup(defaultSpecs())
    const input = openWithSpace()
    expect(fireKeyAndCheckDefault(input, 'ArrowDown')).toBe(true)
    expect(fireKeyAndCheckDefault(input, 'ArrowUp')).toBe(true)
    expect(fireKeyAndCheckDefault(input, 'Home')).toBe(true)
    expect(fireKeyAndCheckDefault(input, 'End')).toBe(true)
    expect(fireKeyAndCheckDefault(input, 'Tab')).toBe(true)
    expect(fireKeyAndCheckDefault(input, 'Enter')).toBe(true)
  })

  it('keeps navigation and Enter working after a disabled row or gap press moves focus away', () => {
    const { execute } = setup([
      spec('undo', { label: 'A' }),
      spec('redo', { label: 'B' }),
      spec('add_extrude', { label: 'C' }),
    ], { verdicts: { redo: 'off' } })
    const input = openWithSpace()
    const disabled = screen.getByRole('option', { name: /B/ })
    const panel = screen.getByRole('dialog')

    const rowPress = createEvent.mouseDown(disabled)
    fireEvent(disabled, rowPress)
    expect(rowPress.defaultPrevented).toBe(true)
    fireEvent.click(disabled)
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    const gapPress = createEvent.mouseDown(panel)
    fireEvent(panel, gapPress)
    expect(gapPress.defaultPrevented).toBe(true)

    input.blur()
    expect(input).not.toHaveFocus()
    fireEvent.keyDown(document.body, { key: 'ArrowDown' })
    expect(activeLabel()).toBe('C')
    fireEvent.keyDown(document.body, { key: 'ArrowUp' })
    expect(activeLabel()).toBe('A')
    fireEvent.keyDown(document.body, { key: 'End' })
    expect(activeLabel()).toBe('C')
    fireEvent.keyDown(document.body, { key: 'Home' })
    expect(activeLabel()).toBe('A')
    const tabEvent = createEvent.keyDown(document.body, { key: 'Tab' })
    fireEvent(document.body, tabEvent)
    expect(tabEvent.defaultPrevented).toBe(true)
    fireEvent.keyDown(document.body, { key: 'Enter' })
    expect(execute).toHaveBeenCalledWith('undo')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('CommandPalette execution and verdicts', () => {
  it('runs the active no-payload entry through the registry and restores focus', () => {
    const { execute } = setup(defaultSpecs())
    const opener = screen.getByTestId('opener')
    opener.focus()
    fireEvent.keyDown(opener, { key: ' ' })
    const input = screen.getByRole('combobox')
    expect(input).toHaveFocus()

    fireEvent.keyDown(input, { key: 'Enter' })

    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledWith('undo')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opener).toHaveFocus()
    expect(modalOwnsEscape()).toBe(false)
  })

  it('closes on an enabled pick even when the command returns a refusal', () => {
    const { execute } = setup(defaultSpecs(), {
      execute: () => ({ ok: false, code: 'refused', message: 'not right now' }),
    })
    const input = openWithSpace()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(execute).toHaveBeenCalledWith('undo')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('runs cancel_draw and cancel_edit after the modal claim has been released', () => {
    const seen: [CommandName, boolean][] = []
    const { execute } = setup([
      spec('cancel_draw', { label: 'Cancel draw' }),
      spec('cancel_edit', { label: 'Cancel edit' }),
    ], {
      execute: (id) => {
        seen.push([id, modalOwnsEscape()])
        return okResult()
      },
    })
    const first = openWithSpace()
    expect(modalOwnsEscape()).toBe(true)
    fireEvent.keyDown(first, { key: 'Enter' })
    expect(seen).toEqual([['cancel_draw', false]])

    const second = openWithSpace()
    fireEvent.change(second, { target: { value: 'cancel_edit' } })
    expect(modalOwnsEscape()).toBe(true)
    fireEvent.keyDown(second, { key: 'Enter' })
    expect(seen).toEqual([['cancel_draw', false], ['cancel_edit', false]])
    expect(execute).toHaveBeenCalledTimes(2)
  })

  it('routes a dialog-keyed entry to its adapter instead of execute and leaves focus to the dialog', () => {
    const dialogField = document.createElement('input')
    dialogField.setAttribute('aria-label', 'dialog field')
    document.body.appendChild(dialogField)
    const adapter = vi.fn(() => {
      expect(modalOwnsEscape()).toBe(false)
      dialogField.focus()
    })
    const execute = vi.fn(() => okResult())
    setup([
      spec('undo', { label: 'Undo' }),
      spec('fillet_corners', {
        label: 'Fillet corners',
        dialog: 'fillet',
        params: { fields: [{ name: 'radius', type: 'number' }], parse: () => ({ ok: true, value: {} }) },
      }),
    ], { execute, adapters: { fillet: adapter } })
    const opener = screen.getByTestId('opener')
    opener.focus()
    fireEvent.keyDown(opener, { key: ' ' })
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'fillet' } })

    fireEvent.keyDown(input, { key: 'Enter' })

    expect(adapter).toHaveBeenCalledTimes(1)
    expect(execute).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(dialogField).toHaveFocus()
    expect(opener).not.toHaveFocus()
    dialogField.remove()
  })

  it('renders a disabled verdict reason and makes disabled rows inert', () => {
    const { execute } = setup([
      spec('undo', { label: 'Enabled' }),
      spec('redo', { label: 'Disabled' }),
    ], { verdicts: { redo: 'nothing to redo' } })
    openWithSpace()
    const disabled = screen.getByRole('option', { name: /Disabled/ })
    expect(disabled).toHaveAttribute('aria-disabled', 'true')
    expect(disabled).toHaveTextContent('nothing to redo')

    fireEvent.mouseDown(disabled)
    fireEvent.click(disabled)
    expect(execute).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('opens with an empty list when the registry has no entries', () => {
    const { execute } = setup([])
    const input = openWithSpace()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(input).toHaveFocus()
    expect(input).not.toHaveAttribute('aria-activedescendant')
    expect(screen.queryAllByRole('option')).toEqual([])

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(execute).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('snapshots verdicts once on open and refreshes them on the next open', () => {
    const verdicts: Record<string, true | string> = { undo: true }
    const { enabled } = setup(defaultSpecs(), { verdicts })
    const input = openWithSpace()
    expect(enabled).toHaveBeenCalledTimes(3)
    expect(screen.getByRole('option', { name: /Undo/ })).not.toHaveAttribute('aria-disabled')

    verdicts.undo = 'now disabled'
    fireEvent.change(input, { target: { value: 'undo' } })
    expect(enabled).toHaveBeenCalledTimes(3)
    expect(screen.getByRole('option', { name: /Undo/ })).not.toHaveAttribute('aria-disabled')

    fireEvent.keyDown(window, { key: 'Escape' })
    openWithSpace()
    expect(enabled).toHaveBeenCalledTimes(6)
    expect(screen.getByRole('option', { name: /Undo/ })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('option', { name: /Undo/ })).toHaveTextContent('now disabled')
  })
})

describe('CommandPalette closing and clicks', () => {
  it('closes on Escape and restores the previously focused element', () => {
    setup(defaultSpecs())
    const opener = screen.getByTestId('opener')
    opener.focus()
    openWithSpace(opener)
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'Escape' })

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(modalOwnsEscape()).toBe(false)
    expect(opener).toHaveFocus()
  })

  it('closes on an outside mousedown and restores focus', () => {
    setup(defaultSpecs())
    const opener = screen.getByTestId('opener')
    opener.focus()
    openWithSpace(opener)

    fireEvent.mouseDown(document.body)

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(opener).toHaveFocus()
  })

  it('does not close on a row press before its click can pick', () => {
    const { execute } = setup(defaultSpecs())
    openWithSpace()
    const row = screen.getByRole('option', { name: /Undo/ })

    fireEvent.mouseDown(row)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(execute).not.toHaveBeenCalled()

    fireEvent.click(row)
    expect(execute).toHaveBeenCalledWith('undo')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('releases the modal claim and removes window listeners when unmounted while open', () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const removeSpy = vi.spyOn(window, 'removeEventListener')
    try {
      const { unmount } = setup(defaultSpecs())
      const input = openWithSpace()
      expect(input).toHaveFocus()
      expect(modalOwnsEscape()).toBe(true)

      const addedKeyDown = addSpy.mock.calls
        .filter(([type]) => type === 'keydown')
        .map(([, listener]) => listener)
      const addedMouseDown = addSpy.mock.calls
        .filter(([type]) => type === 'mousedown')
        .map(([, listener]) => listener)
      expect(addedKeyDown.length).toBeGreaterThanOrEqual(2)
      expect(addedMouseDown.length).toBeGreaterThanOrEqual(1)

      unmount()

      expect(modalOwnsEscape()).toBe(false)
      const removedKeyDown = removeSpy.mock.calls
        .filter(([type]) => type === 'keydown')
        .map(([, listener]) => listener)
      const removedMouseDown = removeSpy.mock.calls
        .filter(([type]) => type === 'mousedown')
        .map(([, listener]) => listener)
      for (const listener of addedKeyDown) expect(removedKeyDown).toContain(listener)
      for (const listener of addedMouseDown) expect(removedMouseDown).toContain(listener)
    } finally {
      addSpy.mockRestore()
      removeSpy.mockRestore()
    }
  })
})
