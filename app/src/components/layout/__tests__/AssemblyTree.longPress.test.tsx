// The assembly tree has three row kinds with one rule: a touch or pen hold is
// the row's right click. A top-level part or mate row has a reorder to resolve,
// so only a hold released in place opens its menu; a sub-assembly child cannot
// be grabbed and takes the shared hold. A hold on empty space opens nothing.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import { AssemblyTree } from '@/components/layout/AssemblyTree'
import type { AssemblyDoc, MateFeature, PartInstance } from '@/types/cad'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import { installPointerEventStub } from '@/testing/pointerEventStub'

installPointerEventStub('mouse')
const htmlProto = HTMLElement.prototype as unknown as Record<string, (pointerId: number) => unknown>
htmlProto.setPointerCapture = () => {}
htmlProto.releasePointerCapture = () => {}
htmlProto.hasPointerCapture = () => false

function instance(handle: string, docId: string): PartInstance {
  return { handle, doc_id: docId, doc_rev: 0, transform: { ...IDENTITY_TRANSFORM }, visible: true }
}

function mate(id: string, label: string): MateFeature {
  return {
    id,
    mate: {
      kind: 'fixed',
      label,
      ref_a: { part: 'p1', anchor: 'a1' },
      ref_b: { part: 'p2', anchor: 'b1' },
    },
  }
}

const instances = [instance('p1', 'part-a'), instance('p2', 'part-b'), instance('p3', 'part-c')]
const mates = [mate('m1', 'Fix 1'), mate('m2', 'Fix 2')]

const childDoc: AssemblyDoc = {
  kind: 'assembly',
  features: [{ id: 'cf1', kind: 'part_instance', instance: instance('bolt', 'part-bolt') }],
}

const noop = () => {}

function renderTree(props: Partial<React.ComponentProps<typeof AssemblyTree>> = {}) {
  return render(
    <AssemblyTree
      instances={instances}
      builtins={[]}
      mates={mates}
      subassemblies={{ 'asm-sub': childDoc }}
      docKindOf={docId => (docId === 'asm-sub' ? 'assembly' : 'part')}
      docNames={{ 'asm-sub': 'Gripper', 'part-bolt': 'Bolt' }}
      labelFor={handle => ({ p1: 'Alpha', p2: 'Beta', p3: 'Gamma', sub: 'Gripper' })[handle]}
      onReorderInstance={noop}
      onReorderMate={noop}
      onOpenPartNewTab={noop}
      onDuplicateInstance={noop}
      onDeleteInstance={noop}
      onToggleVisible={noop}
      onSetVisible={noop}
      onToggleFixed={noop}
      onToggleBuiltinVisible={noop}
      onEditInstance={noop}
      onCommitInstance={noop}
      onCancelInstance={noop}
      onCommitMate={noop}
      onCancelMate={noop}
      onDeleteMate={noop}
      onRequestRenameMate={noop}
      {...props}
    />
  )
}

function rowByName(container: HTMLElement, name: string): HTMLElement {
  const span = [...container.querySelectorAll('.feature-name')].find(node => node.textContent === name)
  if (!span) throw new Error(`row not found: ${name}`)
  return span.closest('.feature-item') as HTMLElement
}

function openLabels(): string[] {
  return [...document.querySelectorAll('.tile-menu-tile')].map(node => node.getAttribute('aria-label') ?? '')
}

function rect(top: number, height: number): DOMRect {
  return {
    top, bottom: top + height, height, left: 0, right: 200, width: 200,
    x: 0, y: top, toJSON: () => {},
  } as DOMRect
}

function layoutRows(container: HTMLElement) {
  ;[...container.querySelectorAll<HTMLElement>('.assembly-part-row')].forEach((el, i) => {
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect(i * 40, 40))
  })
  ;[...container.querySelectorAll<HTMLElement>('.mate-item')].forEach((el, i) => {
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect(i * 40, 40))
  })
  layoutLists(container)
}

// Both cards need a card body the gesture can treat as its bounds.
function layoutLists(container: HTMLElement) {
  container.querySelectorAll<HTMLElement>('.features-list').forEach(list => {
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(rect(0, 400))
  })
}

function press(el: Element, init: PointerEventInit = {}) {
  fireEvent.pointerDown(el, {
    bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, pointerType: 'touch', ...init,
  })
}

function hold(ms = 350) {
  act(() => { vi.advanceTimersByTime(ms) })
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('AssemblyTree long press', () => {
  it('opens a part row menu on a hold released in place, and selects it', () => {
    const onSelectPart = vi.fn()
    const { container } = renderTree({ onSelectPart })
    layoutRows(container)

    const row = rowByName(container, 'Alpha')
    press(row, { clientY: 10 })
    hold()
    // The lifted row is the cue that the hold became the row's grab.
    expect(row).toHaveClass('dragging')
    fireEvent.pointerUp(window, { clientY: 10, clientX: 0, pointerId: 1 })

    expect(openLabels()).toEqual(['Open in new tab', 'Hide', 'Show all parts', 'Duplicate', 'Fix', 'Delete'])
    expect(onSelectPart).toHaveBeenCalledWith('p1')
  })

  it('opens the same items a right-click opens', () => {
    const { container } = renderTree()
    layoutRows(container)

    fireEvent.contextMenu(rowByName(container, 'Alpha'))
    const fromRightClick = openLabels()
    fireEvent.keyDown(window, { key: 'Escape' })

    press(rowByName(container, 'Alpha'), { clientY: 10 })
    hold()
    fireEvent.pointerUp(window, { clientY: 10, clientX: 0, pointerId: 1 })

    expect(openLabels()).toEqual(fromRightClick)
  })

  it('reorders on a hold that travels, and opens nothing', () => {
    const onReorderInstance = vi.fn()
    const { container } = renderTree({ onReorderInstance })
    layoutRows(container)

    press(rowByName(container, 'Gamma'), { clientY: 80 })
    hold()
    fireEvent.pointerMove(window, { clientY: 10, clientX: 0, pointerId: 1 })
    fireEvent.pointerUp(window, { clientY: 10, clientX: 0, pointerId: 1 })

    expect(onReorderInstance).toHaveBeenCalledWith('p3', 'p1')
    expect(openLabels()).toEqual([])
  })

  it('leaves a short tap as a select', () => {
    const onSelectPart = vi.fn()
    const { container } = renderTree({ onSelectPart })
    layoutRows(container)

    press(rowByName(container, 'Alpha'), { clientY: 10 })
    fireEvent.pointerUp(window, { clientY: 10, clientX: 0, pointerId: 1 })
    fireEvent.click(rowByName(container, 'Alpha'))

    expect(onSelectPart).toHaveBeenCalledWith('p1')
    expect(openLabels()).toEqual([])
  })

  it('keeps the hold release click from selecting the row again', () => {
    const onSelectPart = vi.fn()
    const { container } = renderTree({ onSelectPart })
    layoutRows(container)

    press(rowByName(container, 'Alpha'), { clientY: 10 })
    hold()
    fireEvent.pointerUp(window, { clientY: 10, clientX: 0, pointerId: 1 })
    // The right-click selects once; the trailing click must not repeat it.
    expect(onSelectPart).toHaveBeenCalledTimes(1)
    fireEvent.click(rowByName(container, 'Alpha'))
    expect(onSelectPart).toHaveBeenCalledTimes(1)
  })

  it('cancels the hold when a second finger lands', () => {
    const { container } = renderTree()
    layoutRows(container)

    press(rowByName(container, 'Alpha'), { clientY: 10 })
    hold()
    fireEvent.pointerDown(window, {
      pointerType: 'touch', pointerId: 2, isPrimary: false, button: 0, clientX: 60, clientY: 60,
    })
    fireEvent.pointerUp(window, { clientY: 10, clientX: 0, pointerId: 1 })

    expect(openLabels()).toEqual([])
  })

  it('swallows the platform context menu during the hold', () => {
    const { container } = renderTree()
    layoutRows(container)

    press(rowByName(container, 'Alpha'), { clientY: 10 })
    hold()
    expect(fireEvent.contextMenu(rowByName(container, 'Alpha'))).toBe(false)
    fireEvent.pointerUp(window, { clientY: 10, clientX: 0, pointerId: 1 })

    expect(openLabels()).toHaveLength(6)
  })

  it('opens the mate menu on a mate row hold', () => {
    const onSelectMate = vi.fn()
    const { container } = renderTree({ onSelectMate })
    layoutRows(container)

    press(rowByName(container, 'Fix 1'), { clientY: 10 })
    hold()
    fireEvent.pointerUp(window, { clientY: 10, clientX: 0, pointerId: 1 })

    expect(openLabels()).toEqual(['Rename', 'Delete'])
    expect(onSelectMate).toHaveBeenCalledWith('m1')
  })

  it('opens the child menu on a sub-assembly leaf hold, without grabbing its parent', () => {
    const onSelectPart = vi.fn()
    const onReorderInstance = vi.fn()
    const { container } = renderTree({
      instances: [instance('sub', 'asm-sub')],
      onSelectPart,
      onReorderInstance,
    })
    fireEvent.click(container.querySelector('[aria-label="Expand Gripper"]') as HTMLButtonElement)
    layoutLists(container)

    const bolt = rowByName(container, 'Bolt')
    press(bolt, { clientY: 20 })
    hold()
    // A child row cannot be grabbed, so its cue is the shared held accent.
    expect(bolt).toHaveClass('held')
    fireEvent.pointerMove(window, { clientY: 120, clientX: 0, pointerId: 1 })
    fireEvent.pointerUp(window, { clientY: 120, clientX: 0, pointerId: 1 })

    expect(bolt).not.toHaveClass('dragging')
    expect(bolt).not.toHaveClass('held')
    expect(onReorderInstance).not.toHaveBeenCalled()
    // The hold travelled, so it is no menu request either.
    expect(openLabels()).toEqual([])

    press(bolt, { clientY: 20 })
    hold()
    expect(bolt).toHaveClass('held')
    fireEvent.pointerUp(window, { clientY: 20, clientX: 0, pointerId: 1 })
    expect(openLabels()).toEqual(['Open in new tab'])
    expect(onSelectPart).toHaveBeenCalledWith('sub', 'bolt')
  })

  it('wears the held cue on an edited part row, whose grab is refused', () => {
    const { container } = renderTree({ editingInstanceHandle: 'p1' })
    layoutRows(container)

    const row = rowByName(container, 'Alpha')
    press(row, { clientY: 10 })
    hold()
    expect(row).toHaveClass('held')
    expect(row).not.toHaveClass('dragging')
    fireEvent.pointerUp(window, { clientY: 10, clientX: 0, pointerId: 1 })

    expect(openLabels()).toEqual(['Open in new tab', 'Hide', 'Show all parts', 'Duplicate', 'Fix', 'Delete'])
  })
})
