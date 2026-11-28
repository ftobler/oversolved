// The reorder gesture is shared by the feature list and the assembly tree, so
// its contract is pinned here rather than twice through the two consumers: what
// counts as a slot, which rows may be grabbed, and what a release reports.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { useRef } from 'react'
import { useRowReorderGesture } from '@/components/layout/useRowReorderGesture'
import type { RowReorderDrop } from '@/components/layout/useRowReorderGesture'
import { installPointerEventStub } from '@/testing/pointerEventStub'

installPointerEventStub('mouse')
const htmlProto = HTMLElement.prototype as unknown as Record<string, (pointerId: number) => unknown>
htmlProto.setPointerCapture = () => {}
htmlProto.releasePointerCapture = () => {}
htmlProto.hasPointerCapture = () => false

interface TestRow {
  id: string
  label: string
  className: string
}

// A row above the movable ones: the real lists have built-ins and sub-assembly
// children there. It must not take part in the slot maths, or every slot would
// be shifted by its presence.
const rows: TestRow[] = [
  { id: 'builtin', label: 'Origin', className: 'builtin-row' },
  { id: 'a', label: 'A', className: 'slot-row' },
  { id: 'b', label: 'B', className: 'slot-row' },
  { id: 'c', label: 'C', className: 'slot-row' },
]

function RowList({
  rowSelector,
  minSlot,
  canDrag,
  onDrop,
  onRowClick,
}: {
  rowSelector: string
  minSlot?: number
  canDrag?: (id: string, index: number) => boolean
  onDrop: (drop: RowReorderDrop) => void
  onRowClick: (id: string, suppressed: boolean) => void
}) {
  const listRef = useRef<HTMLUListElement>(null)
  const gesture = useRowReorderGesture({ listRef, rowSelector, minSlot, canDrag, onDrop })
  return (
    <ul ref={listRef} className="row-list">
      {rows.map((row, index) => (
        <li
          key={row.id}
          className={row.className}
          data-id={row.id}
          onPointerDown={row.className === 'slot-row'
            ? e => gesture.onRowPointerDown(e, { id: row.id, index: index - 1 })
            : undefined}
          onClick={() => onRowClick(row.id, gesture.suppressClick())}
        >
          {row.label}
          <span className="feature-item-actions"><button type="button">menu</button></span>
        </li>
      ))}
    </ul>
  )
}

// jsdom reports a zero rect for everything; the slot maths needs real rows. The
// non-slot row is tall and sits above the three movable rows.
function layout() {
  const tops: Record<string, [number, number]> = {
    builtin: [0, 100],
    a: [100, 40],
    b: [140, 40],
    c: [180, 40],
  }
  for (const el of document.querySelectorAll<HTMLElement>('li[data-id]')) {
    const [top, height] = tops[el.dataset.id as string]
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
      top, bottom: top + height, height, left: 0, right: 200, width: 200,
      x: 0, y: top, toJSON: () => {},
    } as DOMRect)
  }
  vi.spyOn(document.querySelector('.row-list') as HTMLElement, 'getBoundingClientRect').mockReturnValue({
    top: 0, bottom: 400, height: 400, left: 0, right: 200, width: 200,
    x: 0, y: 0, toJSON: () => {},
  } as DOMRect)
}

function row(id: string): HTMLElement {
  return document.querySelector(`li[data-id="${id}"]`) as HTMLElement
}

function press(el: Element, clientY: number, clientX = 0) {
  fireEvent.pointerDown(el, {
    bubbles: true,
    cancelable: true,
    button: 0,
    isPrimary: true,
    pointerId: 0,
    clientX,
    clientY,
  })
}

function move(clientY: number, clientX = 0) {
  fireEvent.pointerMove(window, { clientY, clientX, pointerId: 0 })
}

function release(clientY: number, clientX = 0) {
  fireEvent.pointerUp(window, { clientY, clientX, pointerId: 0 })
}

function renderList(overrides: Partial<Parameters<typeof RowList>[0]> = {}) {
  const onDrop = vi.fn()
  const onRowClick = vi.fn()
  render(
    <RowList
      rowSelector=".slot-row"
      onDrop={onDrop}
      onRowClick={onRowClick}
      {...overrides}
    />,
  )
  layout()
  return { onDrop, onRowClick }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('useRowReorderGesture', () => {
  it('reports the grabbed row, its index and the release slot', () => {
    const { onDrop } = renderList()

    press(row('c'), 180)
    move(110)  // above the first slot row's midpoint
    release(110)

    expect(onDrop).toHaveBeenCalledTimes(1)
    expect(onDrop).toHaveBeenCalledWith({ id: 'c', fromIndex: 2, slot: 0 })
  })

  it('counts only the rows its selector names', () => {
    // With the tall built-in row counted, a release below it would name slot 1
    // (the row's own) instead of slot 0, and the reorder would silently vanish.
    const { onDrop } = renderList()

    press(row('b'), 140)
    move(60)  // below the built-in, above the first slot row
    release(60)

    expect(onDrop).toHaveBeenCalledWith({ id: 'b', fromIndex: 1, slot: 0 })
  })

  it('floors the slot at minSlot', () => {
    const { onDrop } = renderList({ minSlot: 3 })

    press(row('a'), 100)
    move(0)  // above every row but inside the list
    release(0)

    expect(onDrop).toHaveBeenCalledTimes(1)
    expect(onDrop).toHaveBeenCalledWith({ id: 'a', fromIndex: 0, slot: 3 })
  })

  it('does not report a release in the row own slot or the slot below it', () => {
    const { onDrop } = renderList()

    press(row('b'), 140)
    move(150)  // b's own slot (1)
    release(150)
    press(row('b'), 140)
    move(170)  // the slot just below b (2)
    release(170)

    expect(onDrop).not.toHaveBeenCalled()
  })

  it('lets canDrag veto a row', () => {
    const { onDrop } = renderList({ canDrag: id => id !== 'a' })

    press(row('a'), 100)
    move(190)
    release(190)

    expect(onDrop).not.toHaveBeenCalled()
  })

  it('a press on the row action cluster is not a grab', () => {
    const { onDrop } = renderList()

    press(document.querySelector('.feature-item-actions button')!, 100)
    move(190)
    release(190)

    expect(onDrop).not.toHaveBeenCalled()
  })

  it('cancels a release outside the list', () => {
    const { onDrop } = renderList()

    press(row('c'), 180)
    move(110)
    release(110, 500)

    expect(onDrop).not.toHaveBeenCalled()
  })

  it('suppresses the click of the drag release once, and only that click', () => {
    const { onRowClick } = renderList()

    press(row('c'), 180)
    move(110)
    release(110)
    fireEvent.click(row('c'))
    fireEvent.click(row('c'))

    expect(onRowClick).toHaveBeenNthCalledWith(1, 'c', true)
    expect(onRowClick).toHaveBeenNthCalledWith(2, 'c', false)

    // A press that never activates is a plain click.
    press(row('a'), 100)
    release(100)
    fireEvent.click(row('a'))
    expect(onRowClick).toHaveBeenLastCalledWith('a', false)
  })
})
