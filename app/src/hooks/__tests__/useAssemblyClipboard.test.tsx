// The editor half of the assembly clipboard: native copy/paste events, the
// editable-target pass-through, one undo entry per paste through the real
// operation table and wire reducer, and the pasted rows becoming the selection.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import type { AssemblyDoc, Transform3D } from '@/types/cad'
import { useAssemblyClipboard, type AssemblyClipboardOptions } from '@/hooks/useAssemblyClipboard'
import { useAssemblyStore } from '@/stores/assemblyStore'
import { runAssemblyOperation, type AssemblyOperationHost } from '@/utils/assemblyOperations'
import { applyAssemblyWire } from '@/testing/assemblyWireApply'
import { assemblyDocEquals } from '@/utils/assemblyMutations'
import { parseAssemblyClip } from '@/utils/clipboard/assemblyClipboard'
import { acquireModalEscape, resetModalEscape } from '@/utils/core/modalEscape'

const pose = (tx: number): Transform3D => ({ tx, ty: 0, tz: 0, qx: 0, qy: 0, qz: 0, qw: 1 })

function sourceDoc(): AssemblyDoc {
  return {
    kind: 'assembly',
    features: [
      { id: 'fa', kind: 'part_instance', instance: { handle: 'a', doc_id: 'd-a', doc_rev: 1, transform: pose(1) } },
      { id: 'fb', kind: 'part_instance', instance: { handle: 'b', doc_id: 'd-b', doc_rev: 1, transform: pose(2) } },
      { id: 'fc', kind: 'part_instance', instance: { handle: 'c', doc_id: 'd-c', doc_rev: 1, transform: pose(3) } },
      { id: 'm1', kind: 'mate', mate: {
        kind: 'rotating', label: 'Rotating 1', ref_a: { part: 'a', anchor: 'x' }, ref_b: { part: 'b', anchor: 'y' },
      } },
      { id: 'm2', kind: 'mate', mate: {
        kind: 'fixed', label: 'Fixed 1', ref_a: { part: 'b', anchor: 'x' }, ref_b: { part: 'c', anchor: 'y' },
      } },
    ],
  }
}

// A tiny engine stand-in: the real operation runner over the wire twin, with
// an undo stack so one paste can be shown to be one entry.
function engine(start: AssemblyDoc) {
  let current = start
  const undo: AssemblyDoc[] = []
  const host = (): AssemblyOperationHost => ({
    doc: current,
    liveDoc: () => current,
    transforms: {},
    knownPartIds: new Set(['d-a', 'd-b', 'd-c']),
    applySession: () => false,
    applyOneShot: (_label, mutation) => {
      const next = applyAssemblyWire(current, mutation)
      if (assemblyDocEquals(current, next)) return false
      undo.push(current)
      current = next
      return true
    },
    requestSolve: vi.fn(),
    requestSolveOrDefer: vi.fn(),
  })
  return {
    doc: () => current,
    host,
    undoDepth: () => undo.length,
    undo: () => { current = undo.pop() ?? current },
    paste: vi.fn((input: Parameters<AssemblyClipboardOptions['paste']>[0]) => {
      runAssemblyOperation('paste_parts', input, host())
    }),
  }
}

function Harness(props: AssemblyClipboardOptions) {
  useAssemblyClipboard(props)
  return <input data-testid="text" />
}

function mount(eng: ReturnType<typeof engine>, overrides: Partial<AssemblyClipboardOptions> = {}) {
  const props: AssemblyClipboardOptions = {
    liveDoc: eng.doc,
    workspace: 'ws',
    knownPartIds: () => new Set(['d-a', 'd-b', 'd-c']),
    knownAssemblyIds: () => new Set(),
    nameOf: () => undefined,
    cycleReasonFor: () => undefined,
    partsCentre: () => null,
    shiftToCursor: () => null,
    paste: eng.paste,
    reject: vi.fn(),
    info: vi.fn(),
    ...overrides,
  }
  return { props, ...render(<Harness {...props} />) }
}

function copyEvent(target: EventTarget = document): { event: Event; text: () => string } {
  let stored = ''
  const event = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', {
    value: { setData: (_type: string, value: string) => { stored = value }, getData: () => stored },
  })
  target.dispatchEvent(event)
  return { event, text: () => stored }
}

function pasteEvent(text: string, target: EventTarget = document): Event {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { getData: () => text, setData: () => {}, items: [] } })
  target.dispatchEvent(event)
  return event
}

function selectRows(handles: string[]): void {
  useAssemblyStore.setState({
    subject: { kind: 'part', handle: handles[0], from: 'tree' },
    rowSelection: { kind: 'part', ids: new Set(handles) },
  })
}

beforeEach(() => {
  useAssemblyStore.setState({ subject: null, rowSelection: null, transforms: {}, settlingOffsets: {} })
})

afterEach(() => {
  cleanup()
  resetModalEscape()
})

describe('useAssemblyClipboard copy', () => {
  it('copies the selected rows with their internal mate and says what was dropped', () => {
    const eng = engine(sourceDoc())
    const { props } = mount(eng)
    selectRows(['a', 'b'])
    useAssemblyStore.setState({ transforms: { a: pose(9) } })
    const { event, text } = copyEvent()
    expect(event.defaultPrevented).toBe(true)
    const clip = parseAssemblyClip(text())
    if ('reason' in clip) throw new Error(clip.reason)
    expect(clip.parts.map(p => [p.key, p.transform.tx])).toEqual([['a', 9], ['b', 2]])
    expect(clip.mates).toHaveLength(1)
    expect(props.info).toHaveBeenCalledWith('Copied 2 parts and 1 mate; 1 mate to other parts was not copied.')
  })

  it('leaves the browser alone with nothing selected or focus in a text input', () => {
    const eng = engine(sourceDoc())
    const { getByTestId, props } = mount(eng)
    expect(copyEvent().event.defaultPrevented).toBe(false)
    selectRows(['a'])
    expect(copyEvent(getByTestId('text')).event.defaultPrevented).toBe(false)
    expect(props.info).not.toHaveBeenCalled()
  })

  it('leaves the browser copy alone while page text is selected or a dialog is open', () => {
    const eng = engine(sourceDoc())
    const { getByTestId, props } = mount(eng)
    selectRows(['a'])
    const label = document.createElement('p')
    label.textContent = 'Bracket'
    document.body.appendChild(label)
    window.getSelection()!.selectAllChildren(label)
    expect(copyEvent().event.defaultPrevented).toBe(false)
    window.getSelection()!.removeAllRanges()
    label.remove()

    const release = acquireModalEscape()
    expect(copyEvent().event.defaultPrevented).toBe(false)
    release()
    // The one copy that runs, with no dialog and no text selection.
    const { text } = copyEvent()
    const again = acquireModalEscape()
    expect(pasteEvent(text(), getByTestId('text')).defaultPrevented).toBe(false)
    expect(pasteEvent(text()).defaultPrevented).toBe(false)
    again()
    expect(eng.paste).not.toHaveBeenCalled()
    expect(props.info).toHaveBeenCalledTimes(1)
  })

  it('refuses a leaf picked inside a sub-assembly', () => {
    const eng = engine(sourceDoc())
    const { props } = mount(eng)
    useAssemblyStore.setState({ subject: { kind: 'part', handle: 'a', from: 'viewport', leafPath: 'inner' } })
    const { event, text } = copyEvent()
    expect(event.defaultPrevented).toBe(true)
    expect(text()).toBe('')
    expect(props.reject).toHaveBeenCalledWith(expect.stringContaining('sub-assembly'))
  })
})

describe('useAssemblyClipboard paste', () => {
  it('pastes as one undo entry, selects the new rows, and undo removes parts and mate', () => {
    const eng = engine(sourceDoc())
    const { props } = mount(eng)
    selectRows(['a', 'b'])
    const { text } = copyEvent()
    const before = eng.doc()

    const event = pasteEvent(text())
    expect(event.defaultPrevented).toBe(true)
    expect(props.reject).not.toHaveBeenCalled()
    expect(eng.undoDepth()).toBe(1)
    const features = eng.doc().features!
    expect(features).toHaveLength(before.features!.length + 3)
    const pasted = features.slice(-3)
    const handles = pasted.slice(0, 2).map(f => f.instance!.handle)
    expect(handles.some(h => ['a', 'b', 'c'].includes(h))).toBe(false)
    expect(pasted[2].mate!.ref_a.part).toBe(handles[0])
    expect(pasted[2].mate!.ref_b.part).toBe(handles[1])
    expect(pasted[2].mate!.label).toBe('Rotating 2')
    const { rowSelection, subject } = useAssemblyStore.getState()
    expect(rowSelection).toEqual({ kind: 'part', ids: new Set(handles) })
    expect(subject).toEqual({ kind: 'part', handle: handles[0], from: 'tree' })

    eng.undo()
    expect(eng.doc()).toEqual(before)
  })

  it('lands under the cursor as one undo entry, also after the source part is gone', () => {
    const eng = engine(sourceDoc())
    const partsCentre = vi.fn((): [number, number, number] => [10, 20, 30])
    const shiftToCursor = vi.fn((): [number, number, number] => [100, 0, -5])
    mount(eng, { partsCentre, shiftToCursor })
    selectRows(['a', 'b'])
    const { text } = copyEvent()
    expect(partsCentre).toHaveBeenCalledWith(['a', 'b'])

    runAssemblyOperation('delete_part', 'a', eng.host())
    const before = eng.doc()
    expect(before.features!.some(f => f.instance?.handle === 'a')).toBe(false)
    const depth = eng.undoDepth()

    pasteEvent(text())
    // The centre travels in the clip, so nothing is asked of the deleted source.
    expect(shiftToCursor).toHaveBeenCalledWith([10, 20, 30])
    expect(partsCentre).toHaveBeenCalledTimes(1)
    const pasted = eng.doc().features!.slice(-3).flatMap(f => (f.instance ? [f.instance] : []))
    expect(pasted.map(i => i.transform)).toEqual([
      { ...pose(101), tz: -5 },
      { ...pose(102), tz: -5 },
    ])
    expect(useAssemblyStore.getState().rowSelection)
      .toEqual({ kind: 'part', ids: new Set(pasted.map(i => i.handle)) })
    expect(eng.undoDepth()).toBe(depth + 1)
    eng.undo()
    expect(eng.doc()).toEqual(before)
  })

  it('lands at the copied pose when the viewport has no cursor', () => {
    const eng = engine(sourceDoc())
    mount(eng, { partsCentre: () => [10, 20, 30] })
    selectRows(['a'])
    const { text } = copyEvent()
    pasteEvent(text())
    expect(eng.doc().features!.at(-1)!.instance!.transform).toEqual(pose(1))
  })

  it('leaves text that is not a clip to the browser, and a focused input keeps its paste', () => {
    const eng = engine(sourceDoc())
    const { getByTestId, props } = mount(eng)
    expect(pasteEvent('just some text').defaultPrevented).toBe(false)
    selectRows(['a'])
    const { text } = copyEvent()
    expect(pasteEvent(text(), getByTestId('text')).defaultPrevented).toBe(false)
    expect(eng.paste).not.toHaveBeenCalled()
    expect(props.reject).not.toHaveBeenCalled()
  })

  it('says why a sketch clip cannot land, and pastes nothing on an unknown part', () => {
    const eng = engine(sourceDoc())
    const { props } = mount(eng, { knownPartIds: () => new Set(['d-a']) })
    const sketchClip = JSON.stringify({ oversolved: 1, kind: 'sketch-entities' })
    expect(pasteEvent(sketchClip).defaultPrevented).toBe(true)
    expect(props.reject).toHaveBeenCalledWith(
      'The clipboard holds sketch geometry, which cannot be pasted into an assembly.',
    )
    selectRows(['a', 'b'])
    const { text } = copyEvent()
    pasteEvent(text())
    expect(props.reject).toHaveBeenLastCalledWith('A copied part no longer exists in this workspace.')
    expect(eng.paste).not.toHaveBeenCalled()
    expect(eng.undoDepth()).toBe(0)
  })
})
