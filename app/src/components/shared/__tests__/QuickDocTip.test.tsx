// The quick doc as a hover tip on the card header's icon: its delay, every way
// it closes, and the header that carries it. Where it lands is the pure
// quickDocTipPlacement, pinned in its own suite.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { CardHeader } from '@/components/shared/CardHeader'
import { QuickDocContent } from '@/components/shared/QuickDocTip'
import { QUICK_DOCS } from '@/registry/featureQuickDocs'
import icon from '@/assets/icons/feature-extrude.svg'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function renderHeader() {
  const utils = render(
    <CardHeader
      icon={icon}
      iconAlt="extrude"
      title="Extrude 1"
      iconTip={<QuickDocContent doc={QUICK_DOCS.extrude} />}
    />,
  )
  return { ...utils, anchor: screen.getByRole('img', { name: 'extrude' }).parentElement as HTMLElement }
}

function wait(ms: number): void {
  act(() => { vi.advanceTimersByTime(ms) })
}

function openByHover(anchor: HTMLElement): void {
  fireEvent.pointerEnter(anchor)
  wait(500)
  expect(screen.getByRole('tooltip')).toBeInTheDocument()
}

describe('QuickDocTip', () => {
  it('opens after 500 ms on the icon, with the whole quick doc', () => {
    const { anchor } = renderHeader()
    fireEvent.pointerEnter(anchor)
    wait(499)
    expect(screen.queryByRole('tooltip')).toBeNull()

    wait(1)
    const tip = screen.getByRole('tooltip')
    const doc = QUICK_DOCS.extrude
    expect(tip.textContent).toContain('About extrude')
    expect(tip.textContent).toContain(doc.summary)
    for (const step of doc.steps) expect(tip.textContent).toContain(step)
    for (const note of doc.notes ?? []) expect(tip.textContent).toContain(note)
  })

  it('never opens when the pointer leaves before the delay', () => {
    const { anchor } = renderHeader()
    fireEvent.pointerEnter(anchor)
    wait(300)
    fireEvent.pointerLeave(anchor)
    wait(2000)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('waits the full delay again on the next hover', () => {
    const { anchor } = renderHeader()
    openByHover(anchor)
    fireEvent.pointerLeave(anchor)
    fireEvent.pointerEnter(anchor)
    wait(499)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it.each<[string, (anchor: HTMLElement) => void]>([
    ['pointer leave', anchor => fireEvent.pointerLeave(anchor)],
    ['blur', anchor => fireEvent.blur(anchor)],
    ['Escape', () => fireEvent.keyDown(document.body, { key: 'Escape' })],
    ['a press elsewhere', () => fireEvent.pointerDown(document.body)],
  ])('closes on %s', (_name, close) => {
    const { anchor } = renderHeader()
    openByHover(anchor)
    close(anchor)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('closes on a press or Escape whose propagation a handler stops', () => {
    const { anchor } = renderHeader()
    const stop = (event: Event) => event.stopPropagation()
    document.body.addEventListener('pointerdown', stop)
    document.body.addEventListener('keydown', stop)
    try {
      openByHover(anchor)
      fireEvent.pointerDown(anchor)
      expect(screen.queryByRole('tooltip')).toBeNull()
      fireEvent.pointerLeave(anchor)
      openByHover(anchor)
      fireEvent.keyDown(anchor, { key: 'Escape' })
      expect(screen.queryByRole('tooltip')).toBeNull()
    } finally {
      document.body.removeEventListener('pointerdown', stop)
      document.body.removeEventListener('keydown', stop)
    }
  })

  it('drops a pending tip on a press', () => {
    const { anchor } = renderHeader()
    fireEvent.pointerEnter(anchor)
    wait(200)
    fireEvent.pointerDown(anchor)
    wait(2000)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('leaves Escape to the edit it also cancels', () => {
    const { anchor } = renderHeader()
    const onKey = vi.fn()
    document.addEventListener('keydown', onKey)
    openByHover(anchor)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    document.removeEventListener('keydown', onKey)
    expect(onKey).toHaveBeenCalledTimes(1)
    expect((onKey.mock.calls[0][0] as KeyboardEvent).defaultPrevented).toBe(false)
  })

  it('opens at once on keyboard focus and describes the icon', () => {
    const { anchor } = renderHeader()
    // jsdom has no focus modality, so the keyboard case is stated outright.
    vi.spyOn(anchor, 'matches').mockImplementation(selector => selector === ':focus-visible')
    expect(anchor.tabIndex).toBe(0)
    expect(anchor.hasAttribute('aria-describedby')).toBe(false)
    act(() => { anchor.focus() })
    const tip = screen.getByRole('tooltip')
    expect(tip.id).not.toBe('')
    expect(anchor.getAttribute('aria-describedby')).toBe(tip.id)

    act(() => { anchor.blur() })
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(anchor.hasAttribute('aria-describedby')).toBe(false)
  })

  it('does not reopen from the focus a mouse press leaves behind', () => {
    const { anchor } = renderHeader()
    vi.spyOn(anchor, 'matches').mockReturnValue(false)
    openByHover(anchor)
    fireEvent.pointerDown(anchor)
    act(() => { anchor.focus() })
    wait(2000)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('takes no title, so the global tooltip layer cannot add a second tip', () => {
    const { anchor } = renderHeader()
    expect(anchor.closest('[title], [data-tip]')).toBeNull()
  })

  it('drops the tip and its timer with the card', () => {
    const { anchor, unmount } = renderHeader()
    openByHover(anchor)
    unmount()
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('leaves a header without a quick doc with a plain icon', () => {
    const { container } = render(<CardHeader icon={icon} iconAlt="extrude" title="Extrude 1" />)
    const header = container.querySelector('.card-header') as HTMLElement
    const glyph = screen.getByRole('img', { name: 'extrude' })
    expect(glyph.parentElement).toBe(header)
    expect(container.querySelector('[tabindex]')).toBeNull()
    fireEvent.pointerEnter(glyph)
    wait(2000)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})
