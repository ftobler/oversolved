// The shared select (design/ui-style-lit/components/Select and Menu): a button
// trigger and a portalled listbox of option rows. jsdom applies no stylesheet,
// so the look is read from the rules beside the behaviour it drives.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { SelectMenu, type SelectMenuOption } from '../SelectMenu'

const SRC = join(__dirname, '../../..')
const read = (path: string) => readFileSync(join(SRC, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const SHEET = read('components/shared/SelectMenu.css')

const OPTIONS: SelectMenuOption[] = [
  { value: 'blind', label: 'Blind' },
  { value: 'up_to', label: 'Up to' },
  { value: 'up_to_next', label: 'Up to next' },
  { value: 'through_all', label: 'Through all' },
]

function Harness({ onChange = vi.fn(), disabled = false, options = OPTIONS, hint }: {
  onChange?: (value: string) => void
  disabled?: boolean
  options?: SelectMenuOption[]
  hint?: string
}) {
  const [value, setValue] = useState('blind')
  return (
    <SelectMenu
      label="Termination"
      value={value}
      options={options}
      disabled={disabled}
      hint={hint}
      onChange={next => {
        onChange(next)
        setValue(next)
      }}
    />
  )
}

const trigger = () => screen.getByRole('combobox', { name: 'Termination' })

// The row the trigger names as the keyboard highlight.
function highlighted(): string | null {
  const id = trigger().getAttribute('aria-activedescendant')
  return id === null ? null : document.getElementById(id)?.textContent ?? null
}

describe('SelectMenu', () => {
  it('opens on click and lists every option with the current one selected', () => {
    render(<Harness />)
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.click(trigger())
    expect(trigger()).toHaveAttribute('aria-expanded', 'true')
    const options = screen.getAllByRole('option')
    expect(options.map(option => option.textContent)).toEqual([
      'Blind', 'Up to', 'Up to next', 'Through all',
    ])
    expect(options[0]).toHaveAttribute('aria-selected', 'true')
    expect(options[1]).toHaveAttribute('aria-selected', 'false')
    // The list starts its highlight on the current value, as a native popup does.
    expect(highlighted()).toBe('Blind')
    expect(screen.getByRole('listbox', { name: 'Termination' })).toBeInTheDocument()
  })

  it('picks on click, closes, and shows the new value on the trigger', () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('option', { name: 'Up to next' }))
    expect(onChange).toHaveBeenCalledWith('up_to_next')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(trigger()).toHaveTextContent('Up to next')
    expect(trigger()).toHaveAttribute('aria-expanded', 'false')
    expect(trigger()).toHaveFocus()
  })

  it('does not write the value it already holds', () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('option', { name: 'Blind' }))
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('picks with Enter and with Space', () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    fireEvent.click(trigger())
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
    fireEvent.keyDown(trigger(), { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith('up_to')
    expect(screen.queryByRole('listbox')).toBeNull()

    fireEvent.click(trigger())
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
    fireEvent.keyDown(trigger(), { key: ' ' })
    expect(onChange).toHaveBeenLastCalledWith('up_to_next')
  })

  it('closes on Escape without a change', () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    fireEvent.click(trigger())
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
    fireEvent.keyDown(trigger(), { key: 'Escape' })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(trigger()).toHaveFocus()
  })

  it('closes on an outside click without a change', () => {
    const onChange = vi.fn()
    render(<Harness onChange={onChange} />)
    fireEvent.click(trigger())
    fireEvent.mouseDown(document.body)
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('closes when the panel around it scrolls, and when it unmounts', () => {
    const { rerender } = render(<Harness />)
    fireEvent.click(trigger())
    fireEvent.scroll(window)
    expect(screen.queryByRole('listbox')).toBeNull()

    fireEvent.click(trigger())
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    rerender(<div />)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('moves the highlight with the arrows, Home and End, skipping disabled rows', () => {
    const options = OPTIONS.map(option => (
      option.value === 'up_to' ? { ...option, disabled: true } : option
    ))
    render(<Harness options={options} />)
    fireEvent.click(trigger())
    expect(highlighted()).toBe('Blind')
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
    expect(highlighted()).toBe('Up to next')
    fireEvent.keyDown(trigger(), { key: 'Home' })
    expect(highlighted()).toBe('Blind')
    fireEvent.keyDown(trigger(), { key: 'End' })
    expect(highlighted()).toBe('Through all')
    // Down from the last row wraps to the first enabled one.
    fireEvent.keyDown(trigger(), { key: 'ArrowDown' })
    expect(highlighted()).toBe('Blind')
    fireEvent.keyDown(trigger(), { key: 'ArrowUp' })
    expect(highlighted()).toBe('Through all')
  })

  it('jumps to the first letter as the user types', () => {
    render(<Harness />)
    fireEvent.click(trigger())
    fireEvent.keyDown(trigger(), { key: 'u' })
    expect(highlighted()).toBe('Up to')
    // The same letter again walks to the next choice that shares it.
    fireEvent.keyDown(trigger(), { key: 'u' })
    expect(highlighted()).toBe('Up to next')
    fireEvent.keyDown(trigger(), { key: 'b' })
    expect(highlighted()).toBe('Blind')
  })

  it('does not open while disabled', () => {
    render(<Harness disabled />)
    expect(trigger()).toBeDisabled()
    fireEvent.click(trigger())
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('announces a disabled option and refuses to pick it', () => {
    const onChange = vi.fn()
    const options = OPTIONS.map(option => (
      option.value === 'through_all' ? { ...option, disabled: true } : option
    ))
    render(<Harness options={options} onChange={onChange} />)
    fireEvent.click(trigger())
    const disabled = screen.getByRole('option', { name: 'Through all' })
    expect(disabled).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(disabled)
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('listbox')).toBeInTheDocument()
  })

  it('portals the list out of a clipping ancestor', () => {
    const { container } = render(
      <div data-testid="clipper" style={{ overflow: 'hidden', height: 20 }}>
        <Harness />
      </div>,
    )
    fireEvent.click(trigger())
    const list = screen.getByRole('listbox')
    const clipper = screen.getByTestId('clipper')
    expect(clipper.contains(list)).toBe(false)
    expect(document.body.contains(list)).toBe(true)
    expect(container.contains(list)).toBe(false)
  })

  it('never lets a click reach the card behind it', () => {
    const card = vi.fn()
    render(
      <div onClick={card}>
        <Harness />
      </div>,
    )
    fireEvent.click(trigger())
    fireEvent.click(screen.getByRole('option', { name: 'Up to' }))
    expect(card).not.toHaveBeenCalled()
  })

  it('leaves focus where it was when the list opens, and gives it back on Escape', () => {
    render(
      <>
        <button type="button">Pick a face</button>
        <Harness />
      </>,
    )
    const pickSlot = screen.getByRole('button', { name: 'Pick a face' })
    pickSlot.focus()
    fireEvent.click(trigger())
    // The list is not a focus target: an edit session's armed pick slot keeps
    // the focus (and its ring) while the menu is open.
    expect(pickSlot).toHaveFocus()
    fireEvent.keyDown(trigger(), { key: 'Escape' })
    expect(trigger()).toHaveFocus()
  })

  it('names itself from the label and hints through the tooltip layer', () => {
    render(<Harness hint="Where the extrude stops" />)
    const button = trigger()
    expect(button).toHaveAttribute('aria-label', 'Termination')
    expect(button).toHaveAttribute('data-tip', 'Where the extrude stops')
    // The tooltip layer draws data-tip; a native title would draw a second tip.
    expect(button).not.toHaveAttribute('title')
  })

  it('shows an empty value as a placeholder in the muted colour', () => {
    render(
      <SelectMenu
        label="Axis"
        value=""
        options={[{ value: '', label: 'axis', disabled: true }, { value: 'x', label: 'X' }]}
        onChange={vi.fn()}
      />,
    )
    const value = screen.getByRole('combobox', { name: 'Axis' }).querySelector('.select-menu-value')
    expect(value).toHaveTextContent('axis')
    expect(value).toHaveClass('is-empty')
  })

  it('flips the list above a trigger near the bottom of the window', () => {
    interface Rect { width: number; height: number; top: number; bottom: number; left: number; right: number }
    const rect = (values: Rect) => ({ ...values, x: values.left, y: values.top, toJSON: () => values })
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('select-menu-list')) {
        return rect({ width: 200, height: 300, top: 0, bottom: 300, left: 0, right: 200 })
      }
      if (this.classList.contains('select-menu-trigger')) {
        return rect({ width: 200, height: 28, top: 700, bottom: 728, left: 100, right: 300 })
      }
      return rect({ width: 0, height: 0, top: 0, bottom: 0, left: 0, right: 0 })
    })
    render(<Harness />)
    fireEvent.click(trigger())
    const list = screen.getByRole('listbox')
    const top = Number.parseFloat(list.style.top)
    expect(top).toBeLessThan(700)
    expect(list.style.left).toBe('100px')
    expect(list.style.minWidth).toBe('200px')
    expect(list.style.maxHeight).toMatch(/^min\(320px, \d+px\)$/)
    spy.mockRestore()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })
})

describe('select menu CSS', () => {
  function declaration(selector: string, property: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const rule = SHEET.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))
    expect(rule, `${selector} rule in SelectMenu.css`).not.toBeNull()
    const match = new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`).exec(rule![1])
    expect(match, `${property} in ${selector}`).not.toBeNull()
    return match![1].trim()
  }

  it('draws the trigger as a dense neutral well with a text-2 chevron', () => {
    expect(declaration('.select-menu-trigger', 'height')).toBe('var(--h-sm)')
    expect(declaration('.select-menu-trigger', 'background')).toBe('var(--well)')
    expect(declaration('.select-menu-trigger', 'border-radius')).toBe('var(--radius-control-sm)')
    expect(declaration('.select-menu-trigger', 'border')).toBe('none')
    expect(declaration('.select-menu-chevron', 'color')).toBe('var(--text-2)')
    expect(declaration('.select-menu-value.is-empty', 'color')).toBe('var(--text-3)')
  })

  it('draws the list as the frosted menu with 7px rows', () => {
    expect(declaration('.select-menu-list', 'border-radius')).toBe('var(--radius-menu)')
    expect(declaration('.select-menu-list', 'padding')).toBe('5px')
    expect(declaration('.select-menu-list', 'background')).toBe('var(--surface-frost)')
    expect(declaration('.select-menu-list', 'box-shadow')).toBe('var(--shadow-float)')
    expect(declaration('.select-menu-option', 'height')).toBe('var(--h-sm)')
    expect(declaration('.select-menu-option', 'border-radius')).toBe('var(--radius-control-sm)')
    expect(declaration('.select-menu-option', 'font')).toBe('var(--text-body)')
    expect(declaration('.select-menu-option.is-active', 'background')).toBe('var(--raised)')
    expect(declaration('.select-menu-option.is-selected', 'background')).toBe('var(--select-bg)')
    expect(declaration('.select-menu-option.is-disabled', 'color')).toBe('var(--text-disabled)')
  })

  it('takes every colour from the tokens and draws no focus ring', () => {
    expect(SHEET).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
    expect(SHEET).not.toMatch(/outline|:focus/)
  })
})

describe('native select ban', () => {
  function sources(dir: string): string[] {
    return readdirSync(dir).flatMap(name => {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path)
      return /\.tsx$/.test(name) ? [path] : []
    })
  }

  it('keeps the browser popup out of the components and pages', () => {
    // CSS cannot style the native popup, so a bare <select> would bring the
    // OS look back. Every dropdown is SelectMenu.
    const offenders = [
      ...sources(join(SRC, 'components')),
      ...sources(join(SRC, 'pages')),
    ].filter(path => /<select\b/.test(readFileSync(path, 'utf8')))
    expect(offenders).toEqual([])
  })
})
