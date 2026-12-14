// Shift+click in the assembly tree spans one list's drawn order and adds it to
// that list's selection, leaving the one primary subject on the clicked row. The
// two lists keep separate anchors: an instance range selects no mate row, and a
// mate range clears the instance rows. Shift never starts a reorder or a hold.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render } from '@testing-library/react'
import { AssemblyTree } from '@/components/layout/AssemblyTree'
import { useAssemblyStore, DEFAULT_ASSEMBLY_EDITOR_DATA } from '@/stores/assemblyStore'
import { readRowSelection } from '@/utils/assemblySelection'
import type { MateFeature, PartInstance } from '@/types/cad'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import { installPointerEventStub } from '@/testing/pointerEventStub'

installPointerEventStub('mouse')
const htmlProto = HTMLElement.prototype as unknown as Record<string, (pointerId: number) => unknown>
htmlProto.setPointerCapture = () => {}
htmlProto.releasePointerCapture = () => {}
htmlProto.hasPointerCapture = () => false

function instance(handle: string): PartInstance {
  return { handle, doc_id: `doc-${handle}`, doc_rev: 0, transform: { ...IDENTITY_TRANSFORM }, visible: true }
}

function mate(id: string, label: string): MateFeature {
  return {
    id,
    mate: { kind: 'fixed', label, ref_a: { part: 'p1', anchor: 'a1' }, ref_b: { part: 'p2', anchor: 'a2' } },
  }
}

const instances = [instance('p1'), instance('p2'), instance('p3'), instance('p4'), instance('p5')]
const mates = [mate('m1', 'Fix 1'), mate('m2', 'Fix 2'), mate('m3', 'Fix 3')]

const LABELS: Record<string, string> = {
  p1: 'One', p2: 'Two', p3: 'Three', p4: 'Four', p5: 'Five',
}

const noop = () => {}

// The page's wiring in miniature: the tree is presentational, so the harness
// reads the two selection layers off the store and routes the callbacks back to
// it, exactly as AssemblyEditor does.
function renderTree(props: Partial<React.ComponentProps<typeof AssemblyTree>> = {}) {
  function Harness() {
    const subject = useAssemblyStore(s => s.subject)
    const rowSelection = useAssemblyStore(s => s.rowSelection)
    return (
      <AssemblyTree
        instances={instances}
        builtins={[]}
        mates={mates}
        labelFor={handle => LABELS[handle]}
        subject={subject}
        rowSelection={rowSelection}
        onSelectPart={handle => useAssemblyStore.getState().selectPart(handle)}
        onSelectMate={id => useAssemblyStore.getState().selectMate(id)}
        onSelectPartRange={(ids, replaced) => useAssemblyStore.getState().selectPartRange(ids, replaced)}
        onSelectMateRange={(ids, replaced) => useAssemblyStore.getState().selectMateRange(ids, replaced)}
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
  return render(<Harness />)
}

function rowByName(container: HTMLElement, name: string): HTMLElement {
  const span = [...container.querySelectorAll('.feature-name')].find(node => node.textContent === name)
  if (!span) throw new Error(`row not found: ${name}`)
  return span.closest('.feature-item') as HTMLElement
}

function selectedRows(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>('.feature-item.selected')]
    .map(node => node.querySelector('.feature-name')?.textContent ?? '')
}

function rows(kind: 'part' | 'mate'): ReadonlySet<string> {
  return readRowSelection(useAssemblyStore.getState().rowSelection, kind)
}

function layoutRows(container: HTMLElement) {
  const rect = (top: number): DOMRect => ({
    top, bottom: top + 40, height: 40, left: 0, right: 200, width: 200,
    x: 0, y: top, toJSON: () => {},
  } as DOMRect)
  ;[...container.querySelectorAll<HTMLElement>('.assembly-part-row')].forEach((el, i) => {
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect(i * 40))
  })
  ;[...container.querySelectorAll<HTMLElement>('.mate-item')].forEach((el, i) => {
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect(i * 40))
  })
  container.querySelectorAll<HTMLElement>('.features-list').forEach((list) => {
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue({
      top: 0, bottom: 400, height: 400, left: 0, right: 200, width: 200,
      x: 0, y: 0, toJSON: () => {},
    } as DOMRect)
  })
}

beforeEach(() => {
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.setState({ subject: null, rowSelection: null })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('assembly tree Shift+click range', () => {
  it('spans from the clicked anchor to the clicked row, inclusive', () => {
    const { container } = renderTree()
    fireEvent.click(rowByName(container, 'Two'))
    fireEvent.click(rowByName(container, 'Five'), { shiftKey: true })

    expect(rows('part')).toEqual(new Set(['p2', 'p3', 'p4', 'p5']))
    expect(selectedRows(container)).toEqual(['Two', 'Three', 'Four', 'Five'])
    // The primary follows the clicked row: the gizmo and the single-target
    // verbs name it, not the anchor.
    expect(useAssemblyStore.getState().subject).toEqual({ kind: 'part', handle: 'p5' })
  })

  it('re-spans from the same anchor and replaces the previous span', () => {
    const { container } = renderTree()
    fireEvent.click(rowByName(container, 'Three'))
    fireEvent.click(rowByName(container, 'Five'), { shiftKey: true })
    fireEvent.click(rowByName(container, 'One'), { shiftKey: true })

    expect(rows('part')).toEqual(new Set(['p1', 'p2', 'p3']))
  })

  it('keeps the mates list on its own anchor, and a mate range clears the part rows', () => {
    const { container } = renderTree()
    fireEvent.click(rowByName(container, 'One'))
    fireEvent.click(rowByName(container, 'Five'), { shiftKey: true })
    expect(rows('part').size).toBe(5)

    fireEvent.click(rowByName(container, 'Fix 1'))
    fireEvent.click(rowByName(container, 'Fix 3'), { shiftKey: true })

    expect(rows('mate')).toEqual(new Set(['m1', 'm2', 'm3']))
    // A mate range is the other list: the part rows it replaced are not
    // selected, and the two lists never range across each other.
    expect(rows('part').size).toBe(0)
    expect(selectedRows(container)).toEqual(['Fix 1', 'Fix 2', 'Fix 3'])
  })

  it('a part range selects no mate rows', () => {
    const { container } = renderTree()
    fireEvent.click(rowByName(container, 'Fix 1'))
    fireEvent.click(rowByName(container, 'Two'))
    fireEvent.click(rowByName(container, 'Four'), { shiftKey: true })

    expect(rows('part')).toEqual(new Set(['p2', 'p3', 'p4']))
    expect(rows('mate').size).toBe(0)
    expect(selectedRows(container)).toEqual(['Two', 'Three', 'Four'])
  })

  // The Shift press is the range gesture only: a grab or a hold armed here would
  // swallow the click that extends the selection.
  it('does not start a reorder when a Shift press moves', () => {
    const onReorderInstance = vi.fn()
    const { container } = renderTree({ onReorderInstance })
    layoutRows(container)

    const row = rowByName(container, 'Two')
    fireEvent.pointerDown(row, {
      bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, clientX: 0, clientY: 50, shiftKey: true,
    })
    fireEvent.pointerMove(window, { clientX: 0, clientY: 10, pointerId: 1 })
    fireEvent.pointerUp(window, { clientX: 0, clientY: 10, pointerId: 1 })

    expect(row).not.toHaveClass('dragging')
    expect(onReorderInstance).not.toHaveBeenCalled()
  })

  it('does not open the hold menu on a Shift touch press', () => {
    vi.useFakeTimers()
    const { container } = renderTree()
    layoutRows(container)

    const row = rowByName(container, 'Two')
    fireEvent.pointerDown(row, {
      bubbles: true, cancelable: true, button: 0, isPrimary: true,
      pointerId: 1, pointerType: 'touch', clientX: 0, clientY: 50, shiftKey: true,
    })
    act(() => { vi.advanceTimersByTime(400) })
    fireEvent.pointerUp(window, { clientX: 0, clientY: 50, pointerId: 1 })

    expect(document.querySelectorAll('.tile-menu-tile')).toHaveLength(0)
    expect(row).not.toHaveClass('held')
  })
})
