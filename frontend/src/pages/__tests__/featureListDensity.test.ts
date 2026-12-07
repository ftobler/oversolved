// The side panel row spacing is CSS only, and jsdom applies no stylesheet, so
// the sheet that owns it is the source of truth: the one row rule both lists
// share and the h-sm token it reads. The height split's tokens and its arithmetic
// live here; the declarations that actually reach the cards are pinned with
// the effective-value resolver in narrowChrome.test.ts.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(__dirname, '../..')
const PART_CSS = readFileSync(join(SRC, 'pages/Part.css'), 'utf8')
const GLASS_CSS = readFileSync(join(SRC, 'components/layout/Glass.css'), 'utf8')
const TOKENS_CSS = readFileSync(join(SRC, 'components/shared/tokens.css'), 'utf8')

// The declarations of the first rule whose selector is exactly `selector`,
// wherever it sits (an indented rule inside a media block included).
function rulePart(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = PART_CSS.match(new RegExp(`(?:^|\\n)[ \\t]*${escaped}[ \\t]*\\{([^}]*)\\}`))
  expect(match, `${selector} rule in pages/Part.css`).not.toBeNull()
  return match![1]
}

// A custom property's value in that rule.
function declared(selector: string, name: string): string {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(rulePart(selector))
  expect(match, `${name} on ${selector}`).not.toBeNull()
  return match![1].trim()
}

function token(name: string): string {
  return declared(':root', name)
}

// A pixel token as the number the browser would compute.
function px(value: string): number {
  expect(value).toMatch(/^\d+(\.\d+)?px$/)
  return Number.parseFloat(value)
}

// A metric token from the app's one token sheet, as the browser would compute it.
function sheetToken(name: string): number {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(TOKENS_CSS)
  expect(match, `${name} in tokens.css`).not.toBeNull()
  return px(match![1].trim())
}

// The shared row is one rule for both lists; its height is the h-sm floor and
// the 2px below it is the gap to the next row (user, 2026-12-05: 28px rows, 2px
// apart, where they used to be 42px of 7px padding around 28px buttons).
const ROW_RULE = '.feature-item,\n.part-item'

function rowPitch(): number {
  const row = rulePart(ROW_RULE)
  expect(row).toMatch(/min-height:\s*var\(--h-sm\)/)
  expect(row).not.toMatch(/(?:^|[\s;])padding-(?:top|bottom)\s*:/)
  return sheetToken('--h-sm') + Number(/margin-bottom:\s*(\d+)px/.exec(row)![1])
}

describe('feature list density', () => {
  it('draws the feature and part rows from one h-sm rule, 2px apart', () => {
    expect(sheetToken('--h-sm')).toBe(28)
    expect(rowPitch()).toBe(30)
  })

  it('insets a row space-2 on the left and nothing on the right', () => {
    // With the list's own space-2 inset the icon starts 16px into the card and
    // the last button ends at the list's edge (user, 2026-12-05).
    expect(rulePart(ROW_RULE)).toMatch(/padding:\s*0 0 0 var\(--space-2\)/)
    expect(rulePart('.features-list')).toMatch(/padding:\s*0 var\(--space-2\)/)
    expect(rulePart('.parts-list')).toMatch(/padding:\s*0 var\(--space-2\)/)
  })

  it('shrinks the row buttons to h-sm and keeps their icons at the shared size', () => {
    const buttons = /\.feature-edit-btn,[\s\S]*?\.part-context-btn\s*\{([^}]*)\}/.exec(PART_CSS)![1]
    expect(buttons).toMatch(/width:\s*var\(--h-sm\)/)
    expect(buttons).toMatch(/height:\s*var\(--h-sm\)/)
    expect(buttons).toMatch(/padding:\s*0;/)
    const icons = /\.feature-edit-btn \.icon,[\s\S]*?\.part-context-btn \.icon\s*\{([^}]*)\}/.exec(PART_CSS)![1]
    expect(icons).toMatch(/width:\s*var\(--icon-size\)/)
    // The icon size is a shared token now (dialogs and the status card use it too).
    expect(GLASS_CSS).toMatch(/:root\s*\{[^}]*--icon-size:\s*20px/)
    expect(GLASS_CSS).toMatch(/\.feature-icon\s*\{[^}]*width:\s*var\(--icon-size\)/)
    expect(GLASS_CSS).toMatch(/\.feature-icon\s*\{[^}]*height:\s*var\(--icon-size\)/)
  })
})

describe('side panel height split', () => {
  // The height token is pinned as written because jsdom applies no stylesheet;
  // the arithmetic below evaluates it the way the browser does, against the
  // column the cards live in (.floating-left between the top inset and the
  // bottom readout clearance).
  function gapMax(): number {
    const value = token('--left-cards-gap-max')
    expect(value).toMatch(/^\d+px$/)
    return Number.parseFloat(value)
  }

  // The pair's height: the token's two terms, whichever is more. A short column
  // resolves to the capped-gap term, a tall one to the 85% term.
  function basis(column: number): number {
    return Math.max(0.85 * column, column - 2 * gapMax())
  }

  // The card column, not the viewport: .floating-left runs from one floating
  // inset below the .viewport-stage top to the inset plus the readout clearance
  // above its bottom, and the stage sits under the app header and the editor
  // toolbar. Those two bar heights are pinned part by part in
  // narrowChrome.test.ts, because they are the model's other input: the header
  // is its 40px buttons plus 6px padding each side and a 1px border (53px), the
  // part editor's toolbar is also 53 (a 44px mode selector inside 4px padding
  // and a 1px border), and the assembly's lighter toolbar is 49. CssBaseline
  // (main.tsx) makes border-box global, so those heights already include the
  // padding. A test that counted the viewport as the column would allow floors
  // the real column cannot hold.
  const APP_HEADER = 53
  const PART_TOOLBAR = 53
  const ASSEMBLY_TOOLBAR = 49

  function columnFor(viewport: number, toolbar = PART_TOOLBAR): number {
    const inset = px(token('--floating-inset'))
    const clearance = px(token('--readout-clearance'))
    return viewport - APP_HEADER - toolbar - inset - (inset + clearance)
  }

  // The panel's own floor: the two card floors plus the gap between them.
  function panelFloor(top: number, bottom: number): number {
    return top + bottom + px(token('--left-cards-gap'))
  }

  // The panel's used height: its share, raised to the floor where the column
  // can hold it and clamped to the column by min(..., 100%) where it cannot.
  function panelFor(column: number, floor: number): number {
    return Math.max(basis(column), Math.min(floor, column))
  }

  // The open drawer's card column: the only rule that lowers the floors.
  const DRAWER = '.doc-container.panels-open .floating-left'

  it('caps the outer gap on a short column instead of scaling it', () => {
    expect(gapMax()).toBe(24)
    expect(token('--left-cards-height'))
      .toBe('max(85%, 100% - 2 * var(--left-cards-gap-max))')
  })

  it('spends the spare height on the cards on a short column', () => {
    // The capped term beats the 85% share exactly when 15% of the column is
    // wider than the 48px the cap allows. That holds for 400px and for the
    // report's 818px column, where the old share left all 15% empty.
    const cap = 2 * gapMax()
    expect(cap).toBe(48)
    for (const column of [400, 818]) {
      expect(0.15 * column).toBeGreaterThan(cap)
    }
  })

  it('keeps the tall desktop on the 85% share and its centred gap', () => {
    // 1200px clears a 1080p window's inner height (about 950-1000), so a normal
    // desktop gets the capped layout and only a truly tall one keeps the old
    // look. The reset must also come after the token: source order is what lets
    // it win.
    expect(PART_CSS)
      .toMatch(/@media \(min-height: 1200px\) \{\s*:root \{\s*--left-cards-height: 85%;\s*\}\s*\}/)
    const tokenAt = PART_CSS.indexOf('--left-cards-height: max(')
    const resetAt = PART_CSS.indexOf('--left-cards-height: 85%;')
    expect(tokenAt).toBeGreaterThan(-1)
    expect(resetAt).toBeGreaterThan(tokenAt)
    // Without the reset the capped term would win there too and nearly fill the
    // column; the 15% gap is the deliberate desktop look.
    expect(0.15 * 1400).toBeGreaterThan(2 * gapMax())
  })

  it('takes the share, the floors and the gap from tokens', () => {
    // The user asked for the reservation on 2026-11-23: a content hug left the
    // Parts card at a header and one empty row.
    expect(token('--left-bottom-share')).toBe('34%')
    expect(px(token('--left-top-floor'))).toBe(160)
    expect(px(token('--left-bottom-floor'))).toBe(140)
    expect(px(token('--left-cards-gap'))).toBe(16)
  })

  it('keeps the parts list scrolling inside the fixed-basis card', () => {
    const list = rulePart('.parts-list')
    expect(list).toMatch(/overflow-y:\s*auto/)
    expect(list).toMatch(/min-height:\s*0/)
  })

  it('reserves about a third where the column can afford it', () => {
    // On a tall window the share is above the bottom floor and the rest is
    // above the top floor, so the token, not a floor, decides both cards.
    const panel = basis(columnFor(1000))
    const share = 0.34 * panel
    expect(share).toBeGreaterThan(px(token('--left-bottom-floor')))
    expect(panel - share - px(token('--left-cards-gap')))
      .toBeGreaterThan(px(token('--left-top-floor')))
  })

  it('keeps the desktop floors inside the shortest desktop column', () => {
    // 481px is the shortest window that still shows the desktop pair; the
    // drawer block starts at 480. The part editor's column there is 323, seven
    // more than the 316 the two floors need, so the panel floor sets the pair
    // and the clamp never binds on the desktop.
    const top = px(token('--left-top-floor'))
    const bottom = px(token('--left-bottom-floor'))
    const floor = panelFloor(top, bottom)
    expect(floor).toBe(316)
    const column = columnFor(481)
    expect(floor).toBeLessThanOrEqual(column)
    expect(panelFor(column, floor)).toBe(floor)
    expect(basis(column)).toBeLessThan(floor)

    // At the floor the share is under the bottom card's floor, so that card
    // keeps its floor and the top card gets exactly its own.
    expect(0.34 * floor).toBeLessThan(bottom)
    expect(floor - bottom - px(token('--left-cards-gap'))).toBe(top)
  })

  it('clamps the panel to a short drawer column', () => {
    // 568x320 landscape is a real phone turned sideways: its column is
    // 320 - 53 - 53 - 52 = 162, under the drawer pair's 208. The clamp stops
    // the panel at the column so the pair starts at the top (flex-start with
    // zeroed auto margins) and the cards are what overflow into the scrolling
    // drawer column; without it the pair would be centered up over the toolbar.
    const drawerFloor = panelFloor(
      px(declared(DRAWER, '--left-top-floor')),
      px(declared(DRAWER, '--left-bottom-floor')),
    )
    const column = columnFor(320)
    expect(column).toBeLessThan(drawerFloor)
    expect(panelFor(column, drawerFloor)).toBe(column)

    // A drawer column that can hold the pair keeps the floor and never clamps.
    expect(panelFor(columnFor(390), drawerFloor)).toBe(drawerFloor)
  })

  it('fits the drawer floors in the drawer column', () => {
    // The drawer lowers both floors: its column is the viewport less the app
    // header, the editor toolbar and its insets, 232px in the part editor on an
    // 844x390 landscape phone (236px in the assembly, whose toolbar is 4px
    // shorter). A header plus one row is 54px, so each 96px floor has 42px to
    // spare, the pair with the gap is 208px, and the lists scroll under their
    // headers.
    const top = px(declared(DRAWER, '--left-top-floor'))
    const bottom = px(declared(DRAWER, '--left-bottom-floor'))
    // The head is its 16px text line between space-1 above and below; the
    // rebuild button overhangs that line instead of setting the height.
    expect(declared('.sidebar-header', 'padding'))
      .toBe('var(--space-1) var(--space-2) var(--space-1) calc(2 * var(--space-2))')
    expect(declared('.sidebar-header', 'font')).toBe('var(--text-small-strong)')
    expect(TOKENS_CSS).toMatch(/--text-small-strong:\s*500 12px\/16px /)
    const header = 16 + 2 * sheetToken('--space-1')
    expect(header).toBe(24)
    expect(top).toBe(96)
    expect(bottom).toBe(96)
    expect(top - (header + rowPitch())).toBe(42)
    expect(bottom - (header + rowPitch())).toBe(42)

    const pair = panelFloor(top, bottom)
    expect(pair).toBe(208)
    // The requirement, not the column's exact value: the column moves with the
    // engine's box model, the pair must fit the worst of the two editors.
    expect(pair).toBeLessThanOrEqual(columnFor(390))
    expect(pair).toBeLessThanOrEqual(columnFor(390, ASSEMBLY_TOOLBAR))
    expect(panelFor(columnFor(390), pair)).toBe(pair)

    // A portrait phone's column still affords the reserved share above the
    // floors, so the drawer keeps its third there.
    const portrait = basis(columnFor(667))
    expect(0.34 * portrait).toBeGreaterThan(bottom)
    expect(portrait - 0.34 * portrait - px(token('--left-cards-gap'))).toBeGreaterThan(top)
  })
})
