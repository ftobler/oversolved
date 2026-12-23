// jsdom applies no stylesheet, so the toast's glass look is pinned from the
// source: the stack keeps its bottom-centre placement, error and warning wear
// the status card's tint tokens, and the detail stays muted on every level.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const CSS = readFileSync(join(__dirname, '../ToastContext.css'), 'utf8')

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = CSS.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))
  expect(match, `${selector} rule`).not.toBeNull()
  return match![1]
}

describe('toast stylesheet', () => {
  it('keeps the stack fixed bottom centre and click-through between cards', () => {
    const stack = rule('.toast-stack')
    expect(stack).toMatch(/position:\s*fixed/)
    expect(stack).toMatch(/bottom:\s*24px/)
    expect(stack).toMatch(/left:\s*50%/)
    expect(stack).toMatch(/transform:\s*translateX\(-50%\)/)
    expect(stack).toMatch(/z-index:\s*9999/)
    expect(stack).toMatch(/pointer-events:\s*none/)
  })

  it('tints error and warning cards like the docked status card', () => {
    expect(rule('.toast.toast--error')).toMatch(/var\(--error-bg\)/)
    expect(rule('.toast.toast--error')).toMatch(/color:\s*var\(--error-text\)/)
    expect(rule('.toast.toast--warning')).toMatch(/var\(--warn-bg\)/)
    expect(rule('.toast.toast--warning')).toMatch(/color:\s*var\(--warn\)/)
    expect(rule('.toast')).toMatch(/color:\s*var\(--text\)/)
  })

  it('colours the leading icon by level and keeps the detail muted', () => {
    expect(rule('.toast-icon')).toMatch(/color:\s*var\(--accent\)/)
    expect(rule('.toast--error .toast-icon')).toMatch(/color:\s*var\(--error-text\)/)
    expect(rule('.toast--warning .toast-icon')).toMatch(/color:\s*var\(--warn\)/)
    expect(rule('.toast-detail')).toMatch(/color:\s*var\(--text-2\)/)
  })

  it('centres the icon and the first text line on the close button', () => {
    // flex-start keeps icon and cross on the first line of a wrapped message;
    // the offset makes that line as tall as the button.
    const offset = String.raw`calc\(\(var\(--h-sm\) - var\(--icon-size\)\) \/ 2\)`
    expect(rule('.toast')).toMatch(/align-items:\s*flex-start/)
    expect(rule('.toast-icon')).toMatch(new RegExp(`margin-block:\\s*${offset}`))
    expect(rule('.toast-content')).toMatch(new RegExp(`padding-block:\\s*${offset}`))
  })

  it('draws the close as the neutral icon button', () => {
    const close = rule('.toast-close')
    expect(close).toMatch(/width:\s*var\(--h-sm\)/)
    expect(close).toMatch(/height:\s*var\(--h-sm\)/)
    expect(close).toMatch(/background:\s*transparent/)
    expect(close).toMatch(/color:\s*var\(--text-2\)/)
  })
})
