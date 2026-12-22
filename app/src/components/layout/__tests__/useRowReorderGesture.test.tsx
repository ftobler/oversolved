// The reorder gesture is shared by the feature list and the assembly tree, so
// its contract is pinned here rather than twice through the two consumers: what
// counts as a slot, which rows may be grabbed, and what a release reports.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { fireEvent, render, act } from '@testing-library/react'
import { useLayoutEffect, useRef } from 'react'
import { previewOrder } from '@/components/layout/featureDropSlot'
import { useRowReorderGesture } from '@/components/layout/useRowReorderGesture'
import type { RowHold, RowReorderDrop } from '@/components/layout/useRowReorderGesture'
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
  onHold,
  onRowClick,
}: {
  rowSelector: string
  minSlot?: number
  canDrag?: (id: string, index: number) => boolean
  onDrop: (drop: RowReorderDrop) => void
  onHold?: (hold: RowHold) => void
  onRowClick: (id: string, suppressed: boolean) => void
}) {
  const listRef = useRef<HTMLUListElement>(null)
  const gesture = useRowReorderGesture({ listRef, rowSelector, minSlot, canDrag, onDrop, onHold })
  return (
    <ul ref={listRef} className="row-list" data-dragged={gesture.draggedId ?? ''} data-pressing={gesture.pressing}>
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

function list(): HTMLElement {
  return document.querySelector('.row-list') as HTMLElement
}

function press(el: Element, clientY: number, clientX = 0, pointerType = '') {
  fireEvent.pointerDown(el, {
    bubbles: true,
    cancelable: true,
    button: 0,
    isPrimary: true,
    pointerId: 0,
    clientX,
    clientY,
    ...(pointerType !== '' && { pointerType }),
  })
}

function move(clientY: number, clientX = 0) {
  fireEvent.pointerMove(window, { clientY, clientX, pointerId: 0, buttons: 1 })
}

// What a mouse or a hovering pen sends once its button is up.
function buttonlessMove(clientY: number, pointerType = 'mouse') {
  fireEvent.pointerMove(window, { clientY, clientX: 0, pointerId: 0, pointerType, buttons: 0 })
}

function release(clientY: number, clientX = 0) {
  fireEvent.pointerUp(window, { clientY, clientX, pointerId: 0 })
}

function renderList(overrides: Partial<Parameters<typeof RowList>[0]> = {}) {
  const onDrop = vi.fn()
  const onRowClick = vi.fn()
  const element = (extra: Partial<Parameters<typeof RowList>[0]> = {}) => (
    <RowList
      rowSelector=".slot-row"
      onDrop={onDrop}
      onRowClick={onRowClick}
      {...overrides}
      {...extra}
    />
  )
  const view = render(element())
  layout()
  return {
    onDrop,
    onRowClick,
    rerenderList: (extra: Partial<Parameters<typeof RowList>[0]>) => view.rerender(element(extra)),
  }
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

  it('commits the slot the preview showed, not a slot re-read at the release point', () => {
    // A pointerup can land somewhere no pointermove ever reached; committing a
    // fresh read there would write an order the user never saw.
    const { onDrop } = renderList()

    press(row('c'), 180)
    move(110)  // previews slot 0
    release(190)  // never previewed; the old read would suppress this release

    expect(onDrop).toHaveBeenCalledTimes(1)
    expect(onDrop).toHaveBeenCalledWith({ id: 'c', fromIndex: 2, slot: 0 })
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

describe('useRowReorderGesture hold', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reports a hold released in place as the row menu, not a drop', () => {
    vi.useFakeTimers()
    const onDrop = vi.fn()
    const onHold = vi.fn()
    renderList({ onDrop, onHold })

    press(row('b'), 150, 0, 'touch')
    act(() => { vi.advanceTimersByTime(350) })
    release(150)

    expect(onHold).toHaveBeenCalledTimes(1)
    expect(onHold).toHaveBeenCalledWith({ id: 'b', fromIndex: 1, position: [0, 150] })
    expect(onDrop).not.toHaveBeenCalled()
  })

  it('opens the menu on a stationary hold near the list edge instead of committing the cue', () => {
    // The activation starts auto-scroll from the press point and the cue lands
    // in another slot; the finger never travelled, so the user was never shown
    // an order to commit and the menu must win.
    vi.useFakeTimers()
    const onDrop = vi.fn()
    const onHold = vi.fn()
    renderList({ onDrop, onHold })

    press(row('b'), 10, 0, 'touch')
    act(() => { vi.advanceTimersByTime(350) })
    release(10)

    expect(onHold).toHaveBeenCalledWith({ id: 'b', fromIndex: 1, position: [0, 10] })
    expect(onDrop).not.toHaveBeenCalled()
  })

  it('leaves no phantom lift when a pen drag activates before the hold time', () => {
    // A pen drags as a mouse does, so it activates on the move with the hold
    // timer still armed. Releasing before 350 ms used to orphan that timer, and
    // it re-activated the finished gesture: a ghost row and a stray rAF.
    vi.useFakeTimers()
    const onDrop = vi.fn()
    const onHold = vi.fn()
    renderList({ onDrop, onHold })
    const list = document.querySelector('.row-list') as HTMLElement

    press(row('a'), 100, 0, 'pen')
    move(190)
    expect(list.dataset.dragged).toBe('a')

    release(190)
    expect(onDrop).toHaveBeenCalledTimes(1)
    expect(onDrop).toHaveBeenCalledWith({ id: 'a', fromIndex: 0, slot: 2 })
    expect(list.dataset.dragged).toBe('')

    act(() => { vi.advanceTimersByTime(350) })
    expect(list.dataset.dragged).toBe('')
    expect(onDrop).toHaveBeenCalledTimes(1)
    expect(onHold).not.toHaveBeenCalled()
  })
})

// The stable-slot contract: the slot is read from the row rects frozen at
// activation, never from the layout the preview order produces. This harness
// renders the preview order and re-lays the rows out on every render, the way a
// browser would, so a live read would feed the move back into its own slot.
const previewRows = [
  { id: 'a', height: 40 },
  { id: 'b', height: 100 },
  { id: 'c', height: 40 },
]

function previewRect(top: number, height: number): DOMRect {
  return {
    top, bottom: top + height, height, left: 0, right: 200, width: 200,
    x: 0, y: top, toJSON: () => {},
  } as DOMRect
}

function PreviewList({ onDrop }: { onDrop: (drop: RowReorderDrop) => void }) {
  const listRef = useRef<HTMLUListElement>(null)
  const gesture = useRowReorderGesture({ listRef, rowSelector: '.preview-row', onDrop })
  const ids = previewRows.map(row => row.id)
  const order = gesture.draggedId !== null && gesture.slot !== null
    ? previewOrder(ids, gesture.draggedId, gesture.slot)
    : ids
  const byId = new Map(previewRows.map(row => [row.id, row]))

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    list.getBoundingClientRect = () => previewRect(0, 400)
    let top = 0
    for (const el of list.querySelectorAll<HTMLElement>('.preview-row')) {
      const height = byId.get(el.dataset.id ?? '')?.height ?? 40
      const at = top
      el.getBoundingClientRect = () => previewRect(at, height)
      top += height
    }
  })

  return (
    <ul ref={listRef}>
      {order.map(id => (
        <li
          key={id}
          className="preview-row"
          data-id={id}
          onPointerDown={e => gesture.onRowPointerDown(e, { id, index: ids.indexOf(id) })}
        />
      ))}
    </ul>
  )
}

function renderPreview() {
  const onDrop = vi.fn()
  const view = render(<PreviewList onDrop={onDrop} />)
  return { onDrop, container: view.container }
}

function previewRowIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>('.preview-row')].map(el => el.dataset.id ?? '')
}

function previewPress(el: Element, clientY: number) {
  fireEvent.pointerDown(el, {
    bubbles: true,
    cancelable: true,
    button: 0,
    isPrimary: true,
    pointerId: 0,
    clientY,
  })
}

function previewMove(clientY: number, clientX = 0) {
  fireEvent.pointerMove(window, { clientY, clientX, pointerId: 0, buttons: 1 })
}

function previewRelease(clientY: number, clientX = 0) {
  fireEvent.pointerUp(window, { clientY, clientX, pointerId: 0 })
}

describe('useRowReorderGesture stable slot', () => {
  // One tall row makes the live layout differ from the activation snapshot:
  // after the move, the row under the still pointer is a different height band,
  // so a live read reports a slot one lower than the one the user aimed at.
  it('keeps one slot while the pointer is held still over the moved row', () => {
    const { container, onDrop } = renderPreview()

    previewPress(container.querySelector('.preview-row') as Element, 10)
    previewMove(100)  // below b's midpoint in the committed layout: slot 2
    expect(previewRowIds(container)).toEqual(['b', 'a', 'c'])

    // The preview re-laid the rows out under the same pointer; the slot must
    // not be re-derived from that new layout.
    previewMove(100)
    expect(previewRowIds(container)).toEqual(['b', 'a', 'c'])
    previewMove(100)
    expect(previewRowIds(container)).toEqual(['b', 'a', 'c'])

    previewRelease(100)
    expect(onDrop).toHaveBeenCalledTimes(1)
    expect(onDrop).toHaveBeenCalledWith({ id: 'a', fromIndex: 0, slot: 2 })
    expect(previewRowIds(container)).toEqual(['a', 'b', 'c'])
  })

  it('keeps an upward preview in place on a still pointer', () => {
    const { container, onDrop } = renderPreview()

    previewPress([...container.querySelectorAll('.preview-row')][2], 150)  // c
    previewMove(30)  // before b, below a's midpoint: slot 1
    expect(previewRowIds(container)).toEqual(['a', 'c', 'b'])
    previewMove(30)
    expect(previewRowIds(container)).toEqual(['a', 'c', 'b'])

    previewRelease(30)
    expect(onDrop).toHaveBeenCalledWith({ id: 'c', fromIndex: 2, slot: 1 })
  })

  it('reverts to the committed order when the pointer leaves the list', () => {
    const { container, onDrop } = renderPreview()

    previewPress(container.querySelector('.preview-row') as Element, 10)
    previewMove(100)
    expect(previewRowIds(container)).toEqual(['b', 'a', 'c'])

    previewMove(100, 500)  // horizontally outside the card
    expect(previewRowIds(container)).toEqual(['a', 'b', 'c'])
    previewRelease(100, 500)
    expect(onDrop).not.toHaveBeenCalled()
  })
})

// The list renders the preview order while a row is held, so a gesture whose
// release never arrives leaves the list showing an order the document does not
// hold. Nothing may outlive the gesture: the page losing the pointer stream is
// an abandon, and a press carrying the same pointer proves the release was lost.
describe('useRowReorderGesture stranded release', () => {
  it('abandons the preview when the window loses focus', () => {
    const { container, onDrop } = renderPreview()

    previewPress(container.querySelector('.preview-row') as Element, 10)
    previewMove(100)
    expect(previewRowIds(container)).toEqual(['b', 'a', 'c'])

    fireEvent(window, new Event('blur'))
    expect(previewRowIds(container)).toEqual(['a', 'b', 'c'])

    // The release that finally arrives (and any later one) commits nothing: the
    // gesture it belonged to is over.
    previewRelease(100)
    expect(onDrop).not.toHaveBeenCalled()
  })

  it('abandons the stranded gesture when the same pointer presses again', () => {
    const { container, onDrop } = renderPreview()

    previewPress(container.querySelector('.preview-row') as Element, 10)
    previewMove(100)
    expect(previewRowIds(container)).toEqual(['b', 'a', 'c'])

    // A mouse cannot press while its previous press is still down, so this press
    // proves the release was lost. It must abandon the preview, not inherit it.
    previewPress([...container.querySelectorAll('.preview-row')][2], 150)  // c
    expect(previewRowIds(container)).toEqual(['a', 'b', 'c'])

    previewMove(30)  // c before b, below a's midpoint: slot 1
    expect(previewRowIds(container)).toEqual(['a', 'c', 'b'])

    previewRelease(30)
    expect(onDrop).toHaveBeenCalledTimes(1)
    expect(onDrop).toHaveBeenCalledWith({ id: 'c', fromIndex: 2, slot: 1 })
    // The harness applies no mutation, so the release clears the preview and the
    // list returns to the order it was given.
    expect(previewRowIds(container)).toEqual(['a', 'b', 'c'])
  })

  // A move with no button down is the third proof: the release went somewhere
  // the page could not see (outside the window, before pointer capture exists).
  it.each(['mouse', 'pen'])('drops a %s press whose release was lost before it became a drag', (pointerType) => {
    const { onDrop, onRowClick } = renderList()

    press(row('a'), 110, 0, pointerType)
    expect(list().dataset.pressing).toBe('true')
    buttonlessMove(200, pointerType)
    expect(list().dataset.dragged).toBe('')
    expect(list().dataset.pressing).toBe('false')

    release(200)
    expect(onDrop).not.toHaveBeenCalled()
    fireEvent.click(row('b'))
    expect(onRowClick).toHaveBeenCalledWith('b', false)
  })

  it('ends an active drag on a move with no button down, dropping nothing', () => {
    const { container, onDrop } = renderPreview()

    previewPress(container.querySelector('.preview-row') as Element, 10)
    previewMove(100)
    expect(previewRowIds(container)).toEqual(['b', 'a', 'c'])

    buttonlessMove(100)
    expect(previewRowIds(container)).toEqual(['a', 'b', 'c'])
    previewRelease(100)
    expect(onDrop).not.toHaveBeenCalled()
  })

  it('does not swallow the next click after a drag whose release was lost', async () => {
    const { onRowClick } = renderList()

    press(row('a'), 110)
    move(200)
    expect(list().dataset.dragged).toBe('a')
    buttonlessMove(200)
    await new Promise(resolve => setTimeout(resolve, 0))
    // The built-in row takes no press handler, so nothing else clears the flag.
    fireEvent.click(row('builtin'))
    expect(onRowClick).toHaveBeenCalledWith('builtin', false)
  })

  it('takes the release even when a row stops its propagation', () => {
    const { onDrop } = renderList()
    const target = row('c')
    target.addEventListener('pointerup', e => e.stopPropagation())

    press(row('a'), 110)
    move(210)
    fireEvent.pointerUp(target, { bubbles: true, clientY: 210, clientX: 0, pointerId: 0 })
    expect(onDrop).toHaveBeenCalledTimes(1)
    expect(onDrop).toHaveBeenCalledWith({ id: 'a', fromIndex: 0, slot: 3 })
    expect(list().dataset.dragged).toBe('')
  })

  it('leaves no lifted row when the list changes under an active drag', () => {
    const { onDrop, rerenderList } = renderList()

    press(row('a'), 110)
    move(210)
    expect(list().dataset.dragged).toBe('a')

    rerenderList({ rowSelector: 'li.slot-row' })
    expect(list().dataset.dragged).toBe('')
    expect(list().dataset.pressing).toBe('false')
    release(210)
    expect(onDrop).not.toHaveBeenCalled()
  })
})
