// The shared switch (design/ui-style-lit/components/Switch): a button with the
// switch role whose state is aria-checked, and the sheet that draws it. jsdom
// applies no stylesheet, so the geometry and colours are read from the rules.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { Switch } from '../Switch'

const SRC = join(__dirname, '../../..')
const read = (path: string) => readFileSync(join(SRC, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const SHEET = read('components/shared/Switch.css')

function declaration(selector: string, property: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const rule = SHEET.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))
  expect(rule, `${selector} rule in Switch.css`).not.toBeNull()
  const match = new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+);`).exec(rule![1])
  expect(match, `${property} in ${selector}`).not.toBeNull()
  return match![1].trim()
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path)
    return /\.tsx$/.test(name) ? [path] : []
  })
}

describe('Switch', () => {
  it('reports its state through aria-checked and flips on click', () => {
    const onChange = vi.fn()
    const { rerender } = render(<Switch label="Sections" checked={false} onChange={onChange} />)
    const toggle = screen.getByRole('switch', { name: 'Sections' })
    expect(toggle).not.toBeChecked()
    fireEvent.click(toggle)
    expect(onChange).toHaveBeenCalledWith(true)

    rerender(<Switch label="Sections" checked onChange={onChange} />)
    expect(toggle).toBeChecked()
    fireEvent.click(toggle)
    expect(onChange).toHaveBeenLastCalledWith(false)
  })

  it('keeps its click from the row or panel behind it', () => {
    const behind = vi.fn()
    render(<div onClick={behind}><Switch label="Fixed" checked={false} onChange={vi.fn()} /></div>)
    fireEvent.click(screen.getByRole('switch'))
    expect(behind).not.toHaveBeenCalled()
  })

  it('does nothing while disabled', () => {
    const onChange = vi.fn()
    render(<Switch label="Driven" checked disabled onChange={onChange} />)
    fireEvent.click(screen.getByRole('switch'))
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('switch CSS', () => {
  it('draws a flat 30x16 track at 5px corners, grey when off', () => {
    expect(declaration('.switch', 'width')).toBe('30px')
    expect(declaration('.switch', 'height')).toBe('16px')
    expect(declaration('.switch', 'border-radius')).toBe('5px')
    expect(declaration('.switch', 'border')).toBe('none')
    expect(declaration('.switch', 'background')).toBe('var(--track)')
  })

  it('draws the knob over one half in the grey lit finish, in both states', () => {
    expect(declaration('.switch-knob', 'width')).toBe('15px')
    expect(declaration('.switch-knob', 'height')).toBe('16px')
    expect(declaration('.switch-knob', 'border-radius')).toBe('5px')
    expect(declaration('.switch-knob', 'background')).toBe('linear-gradient(var(--control-top), var(--control-bottom))')
    expect(declaration('.switch-knob', 'box-shadow')).toBe('var(--shadow-lit)')
    expect(declaration(".switch[aria-checked='true'] .switch-knob", 'transform')).toBe('translateX(15px)')
  })

  it('fills the accent over the first 75% of the track when on (user, 2026-12-05)', () => {
    expect(declaration(".switch[aria-checked='true']", 'background'))
      .toBe('linear-gradient(90deg, var(--accent) 75%, var(--track) 75%)')
  })

  it('dims to 40% when disabled', () => {
    expect(declaration('.switch:disabled', 'opacity')).toBe('0.4')
  })

  it('slides only the knob, in 120ms', () => {
    expect(declaration('.switch-knob', 'transition')).toBe('transform 120ms ease-out')
    expect(SHEET.match(/transition/g)).toHaveLength(1)
    expect(SHEET).not.toMatch(/animation|@keyframes/)
  })

  it('takes every colour from the tokens', () => {
    expect(SHEET).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
  })

  it('is the only on/off control in the edit panels and the value dialog', () => {
    const panels = [
      ...sources(join(SRC, 'components/editors')),
      ...sources(join(SRC, 'components/layout')),
      ...sources(join(SRC, 'components/drawing')),
      join(SRC, 'components/Viewport/SectionPanel.tsx'),
      join(SRC, 'components/dialogs/ContextMenuDialog.tsx'),
    ]
    const offenders = panels.filter(path => /type=["']checkbox["']/.test(readFileSync(path, 'utf8')))
    expect(offenders).toEqual([])
  })
})
