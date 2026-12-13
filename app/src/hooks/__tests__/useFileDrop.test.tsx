import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { useFileDrop } from '@/hooks/useFileDrop'
import type { DropContents } from '@/workspace/dropImport'
import { acquireModalEscape, resetModalEscape } from '@/utils/core/modalEscape'

// The window-level receiver: which drags it touches, how the overlay holds
// through a child-crossing drag, and every way a drop stands down.

function fileOf(name: string): File {
  const bytes = new TextEncoder().encode(name)
  return {
    name,
    size: bytes.byteLength,
    type: '',
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    },
  } as unknown as File
}

// jsdom has no DataTransfer; the handlers only read files, types and dropEffect.
function transferOf(files: File[] = [], types: string[] = ['Files']): DataTransfer {
  return { files, types, dropEffect: 'none' } as unknown as DataTransfer
}

// fireEvent answers whether the event survived, so `false` is a prevented one.
// The keys are the library's camelCase event names, not the DOM's.
type DragName = 'dragEnter' | 'dragOver' | 'dragLeave' | 'drop'

function drag(type: DragName, transfer: DataTransfer): boolean {
  return fireEvent[type](window, { dataTransfer: transfer })
}

function Probe({ onDrop, onBlocked, enabled = true }: {
  onDrop: (contents: DropContents) => void
  onBlocked?: (reason: 'modal') => void
  enabled?: boolean
}) {
  const { active } = useFileDrop({ onDrop, onBlocked, enabled })
  return <div data-testid="drop-state">{active ? 'active' : 'idle'}</div>
}

function state(): string {
  return screen.getByTestId('drop-state').textContent ?? ''
}

beforeEach(() => resetModalEscape())

describe('useFileDrop', () => {
  it('prevents the file drag, shows the cue, and delivers the drop once', () => {
    const onDrop = vi.fn()
    render(<Probe onDrop={onDrop} />)
    const transfer = transferOf([fileOf('a.yaml')])

    expect(drag('dragEnter', transfer)).toBe(false)
    expect(drag('dragOver', transfer)).toBe(false)
    expect(state()).toBe('active')
    expect(transfer.dropEffect).toBe('copy')

    expect(drag('drop', transfer)).toBe(false)
    expect(onDrop).toHaveBeenCalledTimes(1)
    expect(onDrop.mock.calls[0]![0].files.map((file: File) => file.name)).toEqual(['a.yaml'])
    expect(state()).toBe('idle')
  })

  it('leaves a text drag completely alone', () => {
    const onDrop = vi.fn()
    render(<Probe onDrop={onDrop} />)
    const transfer = transferOf([], ['text/plain'])

    expect(drag('dragEnter', transfer)).toBe(true)
    expect(drag('dragOver', transfer)).toBe(true)
    expect(state()).toBe('idle')

    drag('drop', transfer)
    expect(onDrop).not.toHaveBeenCalled()
  })

  it('keeps the cue up until the outermost leave of nested enter/leave pairs', () => {
    render(<Probe onDrop={vi.fn()} />)
    const transfer = transferOf()

    drag('dragEnter', transfer)
    drag('dragEnter', transfer)
    drag('dragLeave', transfer)
    expect(state()).toBe('active')

    drag('dragLeave', transfer)
    expect(state()).toBe('idle')
  })

  it('swallows a drop while it is disabled', () => {
    const onDrop = vi.fn()
    const onBlocked = vi.fn()
    render(<Probe onDrop={onDrop} onBlocked={onBlocked} enabled={false} />)
    const transfer = transferOf([fileOf('a.yaml')])

    drag('dragEnter', transfer)
    drag('drop', transfer)

    expect(onDrop).not.toHaveBeenCalled()
    expect(onBlocked).not.toHaveBeenCalled()
    expect(state()).toBe('idle')
  })

  it('stands down for an open modal and reports it', () => {
    const onDrop = vi.fn()
    const onBlocked = vi.fn()
    render(<Probe onDrop={onDrop} onBlocked={onBlocked} />)
    const transfer = transferOf([fileOf('a.yaml')])
    const release = acquireModalEscape()

    drag('drop', transfer)
    expect(onBlocked).toHaveBeenCalledWith('modal')
    expect(onDrop).not.toHaveBeenCalled()

    release()
    drag('drop', transfer)
    expect(onDrop).toHaveBeenCalledTimes(1)
  })

  it('removes its window listeners on unmount', () => {
    const onDrop = vi.fn()
    const { unmount } = render(<Probe onDrop={onDrop} />)

    unmount()
    drag('drop', transferOf([fileOf('a.yaml')]))

    expect(onDrop).not.toHaveBeenCalled()
  })
})
