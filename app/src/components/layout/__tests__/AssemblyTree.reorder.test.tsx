// Reordering in the assembly tree rides the same pointer gesture as the part
// editor's feature rows (useRowReorderGesture): no native draggable row, no
// browser snapshot, and a slot for every pointer position over the list.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import { AssemblyTree } from '@/components/layout/AssemblyTree'
import { moveInstance } from '@/utils/assemblyMutations'
import { installPointerEventStub } from '@/testing/pointerEventStub'
import type { AssemblyDoc, MateFeature, PartInstance } from '@/types/cad'
import type { AssemblyBuiltinListItem } from '@/utils/assemblyRender'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'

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

const builtins: AssemblyBuiltinListItem[] = [
  { id: 'AssemblyOrigin', kind: 'origin', label: 'Origin', visible: true },
  { id: 'AssemblyTop', kind: 'plane', label: 'Top', visible: true },
]

const instances = [instance('p1', 'part-a'), instance('p2', 'part-b'), instance('p3', 'part-c')]
const mates = [mate('m1', 'Fix 1'), mate('m2', 'Fix 2')]

const noop = () => {}

function renderTree(props: Partial<React.ComponentProps<typeof AssemblyTree>> = {}) {
  return render(
    <AssemblyTree
      instances={instances}
      builtins={builtins}
      mates={mates}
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
    />,
  )
}

function rowByName(container: HTMLElement, name: string): HTMLElement {
  const span = [...container.querySelectorAll('.feature-name')].find(node => node.textContent === name)
  if (!span) throw new Error(`row not found: ${name}`)
  return span.closest('.feature-item') as HTMLElement
}

// The rendered order of one list. A part row's own title comes before its
// nested child rows, so the first `.feature-name` under the row is the row.
function partOrder(container: HTMLElement): string[] {
  return [...container.querySelectorAll('.assembly-part-row')]
    .map(row => row.querySelector('.feature-item-title .feature-name')?.textContent ?? '')
}

function mateOrder(container: HTMLElement): string[] {
  return [...container.querySelectorAll('.mate-item')]
    .map(row => row.querySelector('.feature-name')?.textContent ?? '')
}

function insertionLine(container: HTMLElement): Element | null {
  return container.querySelector('.drop-target-top, .drop-target-bottom')
}

function rect(top: number, height: number): DOMRect {
  return {
    top, bottom: top + height, height, left: 0, right: 200, width: 200,
    x: 0, y: top, toJSON: () => {},
  } as DOMRect
}

/** jsdom reports a zero rect for everything. Lay the top-level part rows and
 *  the mate rows out as stacks, and give both lists a card body the gesture can
 *  use as its bounds. */
function layoutRows(container: HTMLElement): HTMLElement[] {
  const partRows = [...container.querySelectorAll<HTMLElement>('.assembly-part-row')]
  partRows.forEach((el, i) => {
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect(i * 40, 40))
  })
  container.querySelectorAll<HTMLElement>('.mate-item').forEach((el, i) => {
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect(i * 40, 40))
  })
  container.querySelectorAll<HTMLElement>('.features-list').forEach(list => {
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(rect(0, 400))
  })
  return partRows
}

function pressRow(
  el: Element,
  init: { clientX?: number; clientY?: number; pointerId?: number; pointerType?: string } = {},
) {
  fireEvent.pointerDown(el, {
    bubbles: true,
    cancelable: true,
    button: 0,
    isPrimary: true,
    pointerId: 0,
    ...init,
  })
}

function movePointer(clientY: number, clientX = 0, pointerId = 0) {
  fireEvent.pointerMove(window, { clientY, clientX, pointerId, buttons: 1 })
}

function releasePointer(clientY: number, clientX = 0, pointerId = 0) {
  fireEvent.pointerUp(window, { clientY, clientX, pointerId })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('AssemblyTree reorder on pointer events', () => {
  it('does not lift a row when the pointer moves after a release the page never saw', () => {
    // The reported bug: a Parts row turned blue with no button held.
    const { container } = renderTree()
    layoutRows(container)

    pressRow(rowByName(container, 'Gamma'), { clientY: 80 })
    fireEvent.pointerMove(window, { clientY: 10, pointerId: 0, buttons: 0 })
    expect(container.querySelector('.dragging')).toBeNull()
    expect(partOrder(container)).toEqual(['Alpha', 'Beta', 'Gamma'])
  })

  it('reorders a part above an earlier one', () => {
    const onReorderInstance = vi.fn()
    const { container } = renderTree({ onReorderInstance })
    layoutRows(container)

    pressRow(rowByName(container, 'Gamma'), { clientY: 80 })
    movePointer(10)  // above the first row's midpoint
    // The held row has already moved: the preview order is the whole cue.
    expect(partOrder(container)).toEqual(['Gamma', 'Alpha', 'Beta'])
    expect(insertionLine(container)).toBeNull()

    releasePointer(10)
    expect(onReorderInstance).toHaveBeenCalledTimes(1)
    expect(onReorderInstance).toHaveBeenCalledWith('p3', 'p1')
    expect(partOrder(container)).toEqual(['Alpha', 'Beta', 'Gamma'])
  })

  it('commits the previewed order through moveInstance', () => {
    // The drop names "before" the row the preview puts at the dragged row's
    // right; applying that to the document must reproduce the rendered order.
    const onReorderInstance = vi.fn()
    const { container } = renderTree({ onReorderInstance })
    layoutRows(container)

    pressRow(rowByName(container, 'Gamma'), { clientY: 80 })
    movePointer(10)
    const previewed = partOrder(container)
    expect(previewed).toEqual(['Gamma', 'Alpha', 'Beta'])

    releasePointer(10)
    expect(onReorderInstance).toHaveBeenCalledWith('p3', 'p1')

    const doc: AssemblyDoc = {
      kind: 'assembly',
      features: instances.map((partInstance, index) => ({
        id: `f${index + 1}`,
        kind: 'part_instance',
        instance: partInstance,
      })),
    }
    const moved = moveInstance(doc, 'p3', 'p1')
    const labels: Record<string, string> = { p1: 'Alpha', p2: 'Beta', p3: 'Gamma' }
    const handles = (moved.features ?? []).flatMap(f => (f.instance ? [f.instance.handle] : []))
    expect(handles.map(handle => labels[handle])).toEqual(previewed)
  })

  it('appends when released in the empty tail', () => {
    const onReorderInstance = vi.fn()
    const { container } = renderTree({ onReorderInstance })
    layoutRows(container)

    pressRow(rowByName(container, 'Alpha'), { clientY: 10 })
    movePointer(300)  // inside the list, below every row
    expect(partOrder(container)).toEqual(['Beta', 'Gamma', 'Alpha'])

    releasePointer(300)
    expect(onReorderInstance).toHaveBeenCalledWith('p1', null)
  })

  it('gates the list hover paint while a row gesture runs', () => {
    // The shared CSS drops the hover look only on a list carrying this class;
    // without it the row under the pointer would repaint mid-drag.
    const { container } = renderTree()
    layoutRows(container)
    const partsList = container.querySelector('[aria-label="Parts"]') as HTMLElement

    expect(partsList).not.toHaveClass('features-list--dragging')

    pressRow(rowByName(container, 'Alpha'), { clientY: 10 })
    movePointer(80)
    expect(partsList).toHaveClass('features-list--dragging')

    releasePointer(80)
    expect(partsList).not.toHaveClass('features-list--dragging')
  })

  it('cancels on pointercancel without dispatching', () => {
    const onReorderInstance = vi.fn()
    const { container } = renderTree({ onReorderInstance })
    layoutRows(container)

    pressRow(rowByName(container, 'Gamma'), { clientY: 80 })
    movePointer(10)
    expect(partOrder(container)).toEqual(['Gamma', 'Alpha', 'Beta'])

    fireEvent.pointerCancel(window, { pointerId: 0 })

    expect(partOrder(container)).toEqual(['Alpha', 'Beta', 'Gamma'])
    expect(rowByName(container, 'Gamma')).not.toHaveClass('dragging')
    releasePointer(10)
    expect(onReorderInstance).not.toHaveBeenCalled()
  })

  it('cancels when the pointer capture is lost before the release', () => {
    const onReorderInstance = vi.fn()
    const { container } = renderTree({ onReorderInstance })
    layoutRows(container)

    const gamma = rowByName(container, 'Gamma')
    pressRow(gamma, { clientY: 80 })
    movePointer(10)
    expect(gamma).toHaveClass('dragging')
    expect(partOrder(container)).toEqual(['Gamma', 'Alpha', 'Beta'])

    fireEvent(gamma, new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 0 }))

    expect(gamma).not.toHaveClass('dragging')
    expect(partOrder(container)).toEqual(['Alpha', 'Beta', 'Gamma'])
    releasePointer(10)
    expect(onReorderInstance).not.toHaveBeenCalled()
  })

  it('a part released over the mates card commits nothing', () => {
    // Each list owns its gesture, so a pointer that leaves the parts card for
    // the mates card below it is a cancel, not a cross-kind reorder.
    const onReorderInstance = vi.fn()
    const onReorderMate = vi.fn()
    const { container } = renderTree({ onReorderInstance, onReorderMate })
    layoutRows(container)
    const partsList = container.querySelector('[aria-label="Parts"]') as HTMLElement
    vi.spyOn(partsList, 'getBoundingClientRect').mockReturnValue(rect(0, 120))

    pressRow(rowByName(container, 'Gamma'), { clientY: 80 })
    movePointer(300)  // the mates card, below the parts card
    expect(partOrder(container)).toEqual(['Alpha', 'Beta', 'Gamma'])
    releasePointer(300)

    expect(onReorderInstance).not.toHaveBeenCalled()
    expect(onReorderMate).not.toHaveBeenCalled()
  })

  it('cancels when the pointer leaves the list', () => {
    const onReorderInstance = vi.fn()
    const { container } = renderTree({ onReorderInstance })
    layoutRows(container)

    pressRow(rowByName(container, 'Gamma'), { clientY: 80 })
    movePointer(10)
    expect(partOrder(container)).toEqual(['Gamma', 'Alpha', 'Beta'])

    movePointer(10, 500)  // horizontally outside the card
    expect(partOrder(container)).toEqual(['Alpha', 'Beta', 'Gamma'])

    releasePointer(10, 500)
    expect(onReorderInstance).not.toHaveBeenCalled()
    expect(rowByName(container, 'Gamma')).not.toHaveClass('dragging')
  })

  it('abandons the drag on Escape and restores the committed order', () => {
    const onReorderInstance = vi.fn()
    const { container } = renderTree({ onReorderInstance })
    layoutRows(container)

    pressRow(rowByName(container, 'Gamma'), { clientY: 80 })
    movePointer(10)
    expect(partOrder(container)).toEqual(['Gamma', 'Alpha', 'Beta'])
    fireEvent.keyDown(window, { key: 'Escape' })

    expect(partOrder(container)).toEqual(['Alpha', 'Beta', 'Gamma'])
    releasePointer(10)
    expect(onReorderInstance).not.toHaveBeenCalled()
  })

  it('a press that never passes the threshold is a click', () => {
    const onReorderInstance = vi.fn()
    const onSelectPart = vi.fn()
    const { container } = renderTree({ onReorderInstance, onSelectPart })
    layoutRows(container)

    const alpha = rowByName(container, 'Alpha')
    pressRow(alpha, { clientY: 10 })
    movePointer(13)  // under the 4px drag threshold
    releasePointer(13)
    fireEvent.click(alpha)

    expect(onSelectPart).toHaveBeenCalledWith('p1')
    expect(onReorderInstance).not.toHaveBeenCalled()
  })

  it('the release click after a drag does not also select', () => {
    const onReorderInstance = vi.fn()
    const onSelectPart = vi.fn()
    const { container } = renderTree({ onReorderInstance, onSelectPart })
    layoutRows(container)

    const gamma = rowByName(container, 'Gamma')
    pressRow(gamma, { clientY: 80 })
    movePointer(10)
    releasePointer(10)
    fireEvent.click(gamma)

    expect(onReorderInstance).toHaveBeenCalledTimes(1)
    expect(onSelectPart).not.toHaveBeenCalled()
  })

  it('a row whose editor is open cannot be grabbed', () => {
    const onReorderInstance = vi.fn()
    const onSelectPart = vi.fn()
    const { container } = renderTree({
      onReorderInstance,
      onSelectPart,
      editingInstanceHandle: 'p1',
    })
    layoutRows(container)

    const alpha = rowByName(container, 'Alpha')
    pressRow(alpha, { clientY: 10 })
    movePointer(80)
    expect(alpha).not.toHaveClass('dragging')
    releasePointer(80)
    expect(onReorderInstance).not.toHaveBeenCalled()

    // The row still selects; only the grab is refused.
    fireEvent.click(alpha)
    expect(onSelectPart).toHaveBeenCalledWith('p1')
  })

  it('a mate drag never yields a part reorder', () => {
    const onReorderInstance = vi.fn()
    const onReorderMate = vi.fn()
    const { container } = renderTree({ onReorderInstance, onReorderMate })
    layoutRows(container)

    pressRow(rowByName(container, 'Fix 2'), { clientY: 40 })
    movePointer(10)  // over Fix 1, inside the mates card
    releasePointer(10)

    expect(onReorderMate).toHaveBeenCalledWith('m2', 'm1')
    expect(onReorderInstance).not.toHaveBeenCalled()
  })

  it('previews a mate drag inside its own list and commits on release', () => {
    const onReorderMate = vi.fn()
    const { container } = renderTree({ onReorderMate })
    layoutRows(container)
    const matesList = container.querySelector('[aria-label="Mates"]') as HTMLElement

    pressRow(rowByName(container, 'Fix 2'), { clientY: 40 })
    movePointer(10)
    expect(mateOrder(container)).toEqual(['Fix 2', 'Fix 1'])
    expect(insertionLine(container)).toBeNull()
    expect(matesList).toHaveClass('features-list--dragging')

    releasePointer(10)
    expect(onReorderMate).toHaveBeenCalledWith('m2', 'm1')
    expect(mateOrder(container)).toEqual(['Fix 1', 'Fix 2'])
    expect(matesList).not.toHaveClass('features-list--dragging')
  })

  it('restores the mate preview on Escape', () => {
    const onReorderMate = vi.fn()
    const { container } = renderTree({ onReorderMate })
    layoutRows(container)

    pressRow(rowByName(container, 'Fix 2'), { clientY: 40 })
    movePointer(10)
    expect(mateOrder(container)).toEqual(['Fix 2', 'Fix 1'])

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(mateOrder(container)).toEqual(['Fix 1', 'Fix 2'])

    releasePointer(10)
    expect(onReorderMate).not.toHaveBeenCalled()
  })

  it('a part drag never yields a mate reorder', () => {
    const onReorderInstance = vi.fn()
    const onReorderMate = vi.fn()
    const { container } = renderTree({ onReorderInstance, onReorderMate })
    layoutRows(container)

    pressRow(rowByName(container, 'Gamma'), { clientY: 80 })
    movePointer(10)
    releasePointer(10)

    expect(onReorderInstance).toHaveBeenCalledWith('p3', 'p1')
    expect(onReorderMate).not.toHaveBeenCalled()
  })

  it('never renders a draggable row, so the native snapshot cannot come back', () => {
    const { container } = renderTree()
    for (const row of container.querySelectorAll('.feature-item')) {
      expect(row.getAttribute('draggable')).toBeNull()
    }
  })
})

describe('AssemblyTree reorder and sub-assemblies', () => {
  const childDoc: AssemblyDoc = {
    kind: 'assembly',
    features: [
      { id: 'cf1', kind: 'part_instance', instance: instance('bolt', 'part-bolt') },
      { id: 'cf2', kind: 'part_instance', instance: instance('nut', 'part-nut') },
    ],
  }

  function renderSubTree(props: Partial<React.ComponentProps<typeof AssemblyTree>> = {}) {
    return renderTree({
      instances: [instance('sub', 'asm-sub'), instance('p2', 'part-b'), instance('p3', 'part-c')],
      subassemblies: { 'asm-sub': childDoc },
      docKindOf: docId => (docId === 'asm-sub' ? 'assembly' : 'part'),
      docNames: { 'part-bolt': 'Bolt', 'part-nut': 'Nut' },
      ...props,
    })
  }

  // Top-level rows are tall because the expanded child rows sit under the
  // sub-assembly row; the child rows themselves are laid out inside that band.
  function layoutSubTree(container: HTMLElement) {
    const partRows = [...container.querySelectorAll<HTMLElement>('.assembly-part-row')]
    partRows.forEach((el, i) => {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect([0, 160, 200][i], 40))
    })
    const childRows = [...container.querySelectorAll<HTMLElement>('.subassembly-row')]
    childRows.forEach((el, i) => {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect([40, 80, 120][i], 40))
    })
    container.querySelectorAll<HTMLElement>('.features-list').forEach(list => {
      vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(rect(0, 400))
    })
    return partRows
  }

  it('a sub-assembly top-level row reorders like any other instance', () => {
    const onReorderInstance = vi.fn()
    const { container } = renderSubTree({ onReorderInstance })
    fireEvent.click(container.querySelector('[aria-label="Expand Gripper"]')!)
    layoutSubTree(container)

    pressRow(rowByName(container, 'Gripper'), { clientY: 10 })
    movePointer(300)
    releasePointer(300)

    expect(onReorderInstance).toHaveBeenCalledWith('sub', null)
  })

  it('keeps a sub-assembly\'s children under it when another part moves above', () => {
    // The preview moves whole top-level rows; the children are rendered inside
    // the sub-assembly's row, so they must travel with it, not stay behind.
    const onReorderInstance = vi.fn()
    const { container } = renderSubTree({ onReorderInstance })
    fireEvent.click(container.querySelector('[aria-label="Expand Gripper"]')!)
    layoutSubTree(container)

    pressRow(rowByName(container, 'Beta'), { clientY: 160 })
    movePointer(10)  // the first slot, above the sub-assembly
    expect(partOrder(container)).toEqual(['Beta', 'Gripper', 'Gamma'])

    const gripper = rowByName(container, 'Gripper')
    expect(partOrder(container)[1]).toBe('Gripper')
    expect(rowByName(container, 'Bolt').closest('.assembly-part-row')).toBe(gripper)
    expect(rowByName(container, 'Nut').closest('.assembly-part-row')).toBe(gripper)
    expect([...gripper.querySelectorAll('.subassembly-row .feature-name')]
      .map(node => node.textContent)).toEqual(['Bolt', 'Nut'])

    releasePointer(10)
    expect(onReorderInstance).toHaveBeenCalledWith('p2', 'sub')
  })

  it('a child row cannot be grabbed', () => {
    const onReorderInstance = vi.fn()
    const { container } = renderSubTree({ onReorderInstance })
    fireEvent.click(container.querySelector('[aria-label="Expand Gripper"]')!)
    layoutSubTree(container)

    const bolt = rowByName(container, 'Bolt')
    pressRow(bolt, { clientY: 40 })
    movePointer(300)
    releasePointer(300)

    expect(bolt).not.toHaveClass('dragging')
    expect(onReorderInstance).not.toHaveBeenCalled()
  })

  it('child rows contribute no drop slot of their own', () => {
    // The slot comes from the top-level rows' rects only. With the child rows
    // counted, a release over the second child would name a slot past every
    // top-level row; the child band must instead resolve to the gap between the
    // sub-assembly and the next instance.
    const onReorderInstance = vi.fn()
    const { container } = renderSubTree({ onReorderInstance })
    fireEvent.click(container.querySelector('[aria-label="Expand Gripper"]')!)
    layoutSubTree(container)

    pressRow(rowByName(container, 'Gamma'), { clientY: 200 })
    movePointer(100)  // over the second child row
    expect(partOrder(container)).toEqual(['Gripper', 'Gamma', 'Beta'])

    releasePointer(100)
    expect(onReorderInstance).toHaveBeenCalledWith('p3', 'p2')
  })
})

describe('AssemblyTree reorder on touch', () => {
  it('does not start a drag from a swipe before the hold', () => {
    vi.useFakeTimers()
    const onReorderInstance = vi.fn()
    const { container } = renderTree({ onReorderInstance })
    layoutRows(container)

    pressRow(rowByName(container, 'Alpha'), { clientY: 10, pointerType: 'touch' })
    movePointer(80)
    releasePointer(80)

    expect(rowByName(container, 'Alpha')).not.toHaveClass('dragging')
    expect(onReorderInstance).not.toHaveBeenCalled()
  })

  it('starts a drag after a long press and reorders on release', () => {
    vi.useFakeTimers()
    const onReorderInstance = vi.fn()
    const { container } = renderTree({ onReorderInstance })
    layoutRows(container)

    pressRow(rowByName(container, 'Alpha'), { clientY: 10, pointerType: 'touch' })
    act(() => { vi.advanceTimersByTime(350) })
    expect(rowByName(container, 'Alpha')).toHaveClass('dragging')

    movePointer(300)
    releasePointer(300)

    expect(onReorderInstance).toHaveBeenCalledWith('p1', null)
  })
})
