// No control draws a focus ring (design/ui-style-lit RECONCILE.md, "Focus
// ring", user 2026-12-05: in the dense panels a ring collided with the next
// row). One zero-specificity rule in index.css clears the browser's ring for
// everything focusable, so a sheet that styles focus again, or suppresses the
// ring for its own control, is either a ring coming back or a dead duplicate.
// The pick-chip box's armed slot keeps its ring, but it is `.picking`, not a
// focus state, so it needs no exemption here.
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const SRC = join(__dirname, '../../..')

// The one place the ring is cleared. A focus rule that is not a ring (a menu
// item's hover fill reached by keyboard, the brand mark's shutter reveal) draws
// no outline, shadow or border, so it needs no entry.
const GLOBAL_SHEET = 'index.css'
const GLOBAL_SELECTOR = ':where(a, button, input, select, textarea, summary, [tabindex]):focus-visible'

// The one ring the app keeps: Home and View options sit on the scene as the
// only DOM replacement for a canvas hit target, pressable and focusable in the
// same square, and no panel row is near them to collide with. Naming the
// selector here is deliberate: a second focus ring anywhere still fails.
const RING_EXEMPT_SELECTORS = new Set(['.gizmo-corner-btn:focus-visible'])

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name === 'node_modules' || name === '__tests__') continue
      walk(path, out)
    } else {
      out.push(path)
    }
  }
  return out
}

const files = walk(SRC)

// Every rule as sheet, selector and declarations. A nested block (`@media`)
// contributes its inner rules, since the selector match starts after a brace.
function rules(path: string): Array<{ sheet: string; selector: string; body: string }> {
  const css = readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map(m => ({ sheet: relative(SRC, path), selector: m[1].trim(), body: m[2] }))
}

const cssRules = files.filter(f => f.endsWith('.css')).flatMap(rules)

const FOCUS_STATE = /:focus(?:-visible|-within)?\b/
// A ring in any form: an outline, a glow or a border change. A corner radius
// alone draws nothing.
const RING = /(?:^|[;\s])(?:outline(?:-[a-z]+)?|box-shadow|border(?!-radius)(?:-[a-z]+)*)\s*:/
const OUTLINE_NONE = /(?:^|[;\s])outline\s*:\s*(?:none|0)\s*(?:;|$)/
// MUI `sx` or a styled object keyed on a focus state.
const INLINE_FOCUS = /['"`]&?:focus|Mui-focusVisible/

const isGlobal = (r: { sheet: string; selector: string }) =>
  r.sheet === GLOBAL_SHEET && r.selector === GLOBAL_SELECTOR

describe('focus ring', () => {
  it('is cleared once, globally, at zero specificity', () => {
    const global = cssRules.filter(isGlobal)
    expect(global).toHaveLength(1)
    expect(global[0].body).toMatch(OUTLINE_NONE)
  })

  it('no stylesheet draws a ring on a focus state', () => {
    const offenders = cssRules
      .filter(r => FOCUS_STATE.test(r.selector) && RING.test(r.body) && !isGlobal(r))
      .filter(r => !RING_EXEMPT_SELECTORS.has(r.selector))
      .map(r => `${r.sheet}: ${r.selector}`)
    expect(offenders).toEqual([])
  })

  it('keeps the gizmo corner buttons the one ring it allows', () => {
    // The exemption above must not go stale: the named selector has to exist
    // and really draw its ring.
    const ring = cssRules.filter(r => RING_EXEMPT_SELECTORS.has(r.selector))
    expect(ring).toHaveLength(1)
    expect(ring[0].sheet).toBe('components/misc/GizmoCorner.css')
    expect(RING.test(ring[0].body)).toBe(true)
  })

  it('no stylesheet suppresses the ring for its own control', () => {
    const offenders = cssRules
      .filter(r => OUTLINE_NONE.test(r.body) && !isGlobal(r))
      .map(r => `${r.sheet}: ${r.selector}`)
    expect(offenders).toEqual([])
  })

  it('no component styles a focus state inline', () => {
    const offenders = files
      .filter(f => /\.tsx?$/.test(f))
      .filter(f => INLINE_FOCUS.test(readFileSync(f, 'utf8')))
      .map(f => relative(SRC, f))
    expect(offenders).toEqual([])
  })

  it('switches off the focus ripple of the MUI icon button', () => {
    // The toast's close button; its keyboard focus would pulse a ripple.
    const main = readFileSync(join(SRC, 'main.tsx'), 'utf8')
    expect(main).toMatch(/MuiIconButton:\s*\{\s*defaultProps:\s*\{\s*disableFocusRipple:\s*true/)
  })

  it('the patterns catch what they guard', () => {
    // Without this a typo in a pattern would pass the tree vacuously.
    expect(FOCUS_STATE.test('.a:focus')).toBe(true)
    expect(FOCUS_STATE.test('.a:has(input:focus-visible)')).toBe(true)
    expect(FOCUS_STATE.test('.a:focus-within')).toBe(true)
    expect(FOCUS_STATE.test('.a:hover')).toBe(false)
    expect(RING.test('\n  outline: 2px solid #4fc3f7;')).toBe(true)
    expect(RING.test('\n  outline-offset: -2px;')).toBe(true)
    expect(RING.test('\n  box-shadow: 0 0 0 2px red;')).toBe(true)
    expect(RING.test('\n  border-color: #4fc3f7;')).toBe(true)
    expect(RING.test('\n  background: #2a2a2a;\n  color: #fff;')).toBe(false)
    expect(RING.test('\n  border-radius: 4px;')).toBe(false)
    expect(OUTLINE_NONE.test('\n  cursor: pointer;\n  outline: none;\n')).toBe(true)
    expect(OUTLINE_NONE.test('\n  outline: 2px solid #fff;')).toBe(false)
    expect(INLINE_FOCUS.test("sx={{ '&:focus-visible': { outline: 0 } }}")).toBe(true)
    expect(INLINE_FOCUS.test("sx={{ '&.Mui-focusVisible': {} }}")).toBe(true)
    expect(INLINE_FOCUS.test('input.focus()')).toBe(false)
  })
})
