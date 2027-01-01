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

interface TreeOptions {
  // The lists as drawn. A test that removes a row rerenders with the row gone,
  // which is how a deleted anchor or instance reaches the gesture.
  instances?: PartInstance[]
  mates?: MateFeature[]
  editingInstanceHandle?: string
  editingMateId?: string
  onReorderInstance?: (handle: string, before: string | null) => void
  onReorderMate?: (id: string, before: string | null) => void
}

// The page's wiring in miniature: the tree is presentational, so the harness
// reads the two selection layers off the store and routes the callbacks back to
// it, exactly as AssemblyEditor does.
function Harness({ options }: { options: TreeOptions }) {
  const subject = useAssemblyStore(s => s.subject)
  const rowSelection = useAssemblyStore(s => s.rowSelection)
  return (
    <AssemblyTree
      instances={options.instances ?? instances}
      builtins={[]}
      mates={options.mates ?? mates}
      labelFor={handle => LABELS[handle]}
      subject={subject}
      rowSelection={rowSelection}
      onSelectPart={handle => useAssemblyStore.getState().selectPart(handle)}
      onSelectMate={id => useAssemblyStore.getState().selectMate(id)}
      onFocusPart={handle => useAssemblyStore.getState().focusPart(handle)}
      onFocusMate={id => useAssemblyStore.getState().focusMate(id)}
      onSelectPartRange={(ids, replaced) => useAssemblyStore.getState().selectPartRange(ids, replaced)}
      onSelectMateRange={(ids, replaced) => useAssemblyStore.getState().selectMateRange(ids, replaced)}
      editingInstanceHandle={options.editingInstanceHandle}
      editingMateId={options.editingMateId}
      onReorderInstance={options.onReorderInstance ?? noop}
      onReorderMate={options.onReorderMate ?? noop}
      onOpenPartNewTab={noop}
      onDuplicateInstance={noop}
      onAlignInstance={noop}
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
    />
  )
}

function renderTree(options: TreeOptions = {}) {
  const result = render(<Harness options={options} />)
  return {
    ...result,
    // Draw a different list without remounting: the tree's gestures keep their
    // anchors across the rerender, which is what a deleted row looks like.
    show: (next: TreeOptions) => result.rerender(<Harness options={next} />),
  }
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

function menuLabels(): string[] {
  return [...document.querySelectorAll('.tile-menu-tile')]
    .map(node => node.getAttribute('aria-label') ?? '')
}

// A touch hold released where it started: the row's menu request, through the
// reorder gesture or the shared long press. The row must already be laid out.
function holdRow(row: HTMLElement, clientY: number) {
  fireEvent.pointerDown(row, {
    bubbles: true, cancelable: true, button: 0, isPrimary: true,
    pointerId: 1, pointerType: 'touch', clientX: 0, clientY,
  })
  act(() => { vi.advanceTimersByTime(400) })
  fireEvent.pointerUp(window, { clientX: 0, clientY, pointerId: 1 })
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
    expect(useAssemblyStore.getState().subject).toEqual({ kind: 'part', handle: 'p5', from: 'tree' })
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

  it('treats a Shift+click with nothing to span from as a plain click', () => {
    const { container } = renderTree()
    fireEvent.click(rowByName(container, 'Three'), { shiftKey: true })

    expect(rows('part')).toEqual(new Set(['p3']))
    expect(useAssemblyStore.getState().subject).toEqual({ kind: 'part', handle: 'p3', from: 'tree' })
    expect(selectedRows(container)).toEqual(['Three'])
  })

  it('falls back to the first selected row when the anchor row is gone', () => {
    const { container, show } = renderTree()
    fireEvent.click(rowByName(container, 'One'))
    fireEvent.click(rowByName(container, 'Three'), { shiftKey: true })
    expect(rows('part')).toEqual(new Set(['p1', 'p2', 'p3']))

    // The anchor row is deleted before the next Shift+click: a stale anchor
    // cannot span, so the first selected row still in the list becomes it.
    show({ instances: instances.filter(inst => inst.handle !== 'p1') })
    act(() => { useAssemblyStore.getState().selectPartRange([], ['p1']) })
    fireEvent.click(rowByName(container, 'Four'), { shiftKey: true })

    // A span from Two reaches Four; a stale or missing anchor would add Four
    // alone.
    expect(rows('part')).toEqual(new Set(['p2', 'p3', 'p4']))
  })

  it('a plain click after a span ends the chain, so the next span starts there', () => {
    const { container } = renderTree()
    fireEvent.click(rowByName(container, 'Two'))
    fireEvent.click(rowByName(container, 'Four'), { shiftKey: true })
    fireEvent.click(rowByName(container, 'Five'))  // ends the chain on p5
    expect(rows('part')).toEqual(new Set(['p5']))

    fireEvent.click(rowByName(container, 'Two'), { shiftKey: true })  // p5..p2
    expect(rows('part')).toEqual(new Set(['p2', 'p3', 'p4', 'p5']))
  })

  // An explicit deselect is one gesture: no row may stay highlighted behind it,
  // or the next row menu would still resolve the dropped range.
  it('clears the highlighted rows when the selection is dropped', () => {
    const { container } = renderTree()
    fireEvent.click(rowByName(container, 'Two'))
    fireEvent.click(rowByName(container, 'Four'), { shiftKey: true })
    expect(selectedRows(container)).toEqual(['Two', 'Three', 'Four'])

    act(() => { useAssemblyStore.getState().selectPart(null) })

    expect(selectedRows(container)).toEqual([])
    expect(rows('part').size).toBe(0)
  })

  it('a right-click inside the range keeps it, so the menu can act on the batch', () => {
    const { container } = renderTree()
    fireEvent.click(rowByName(container, 'Two'))
    fireEvent.click(rowByName(container, 'Four'), { shiftKey: true })
    const primary = useAssemblyStore.getState().subject

    fireEvent.contextMenu(rowByName(container, 'Three'))

    expect(rows('part')).toEqual(new Set(['p2', 'p3', 'p4']))
    expect(useAssemblyStore.getState().subject).toEqual(primary)
    expect(menuLabels()).toContain('Hide 3 items')
  })

  it('a mate right-click inside the mate range keeps it', () => {
    const { container } = renderTree()
    fireEvent.click(rowByName(container, 'Fix 1'))
    fireEvent.click(rowByName(container, 'Fix 3'), { shiftKey: true })

    fireEvent.contextMenu(rowByName(container, 'Fix 2'))

    expect(rows('mate')).toEqual(new Set(['m1', 'm2', 'm3']))
    expect(menuLabels()).toEqual(['Rename', 'Delete'])
  })

  // A touch or pen hold inside a range opens that range's menu too, on either
  // list and on an edited row, whose menu comes from the shared long press.
  it('a touch hold inside the part range keeps it', () => {
    vi.useFakeTimers()
    const { container } = renderTree()
    fireEvent.click(rowByName(container, 'Two'))
    fireEvent.click(rowByName(container, 'Four'), { shiftKey: true })
    layoutRows(container)

    holdRow(rowByName(container, 'Three'), 90)

    expect(rows('part')).toEqual(new Set(['p2', 'p3', 'p4']))
    expect(menuLabels()).toContain('Hide 3 items')
  })

  it('a touch hold inside the mate range keeps it', () => {
    vi.useFakeTimers()
    const { container } = renderTree()
    fireEvent.click(rowByName(container, 'Fix 1'))
    fireEvent.click(rowByName(container, 'Fix 3'), { shiftKey: true })
    layoutRows(container)

    holdRow(rowByName(container, 'Fix 2'), 50)

    expect(rows('mate')).toEqual(new Set(['m1', 'm2', 'm3']))
    expect(menuLabels()).toEqual(['Rename', 'Delete'])
  })

  it('a touch hold on an edited row inside the range keeps it', () => {
    vi.useFakeTimers()
    const { container } = renderTree({ editingInstanceHandle: 'p3', editingMateId: 'm2' })
    fireEvent.click(rowByName(container, 'Two'))
    fireEvent.click(rowByName(container, 'Four'), { shiftKey: true })
    fireEvent.click(rowByName(container, 'Fix 1'))
    fireEvent.click(rowByName(container, 'Fix 3'), { shiftKey: true })
    layoutRows(container)

    // Part rows first: the mate range replaced the part rows, so re-span it.
    fireEvent.click(rowByName(container, 'Two'))
    fireEvent.click(rowByName(container, 'Four'), { shiftKey: true })
    holdRow(rowByName(container, 'Three'), 90)
    expect(rows('part')).toEqual(new Set(['p2', 'p3', 'p4']))
    expect(menuLabels()).toContain('Hide 3 items')

    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(rowByName(container, 'Fix 1'))
    fireEvent.click(rowByName(container, 'Fix 3'), { shiftKey: true })
    holdRow(rowByName(container, 'Fix 2'), 50)
    expect(rows('mate')).toEqual(new Set(['m1', 'm2', 'm3']))
    expect(menuLabels()).toEqual(['Rename', 'Delete'])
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
    fireEvent.pointerMove(window, { clientX: 0, clientY: 10, pointerId: 1, buttons: 1 })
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
