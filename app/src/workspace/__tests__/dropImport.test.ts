import { describe, it, expect, vi } from 'vitest'
import { bagFromFiles, dropContents, planDrop } from '@/workspace/dropImport'

// The pure half of the drop gesture: what a DataTransfer becomes, which import
// path a drop takes, and how its files become one bag. No DOM and no store, so
// the rules are read here and the pages only choose the destination.

function fileOf(name: string, bytes: number[] | string): File {
  const payload = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : new Uint8Array(bytes)
  return {
    name,
    size: payload.byteLength,
    async arrayBuffer() {
      return payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength)
    },
  } as unknown as File
}

function textOf(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes)
}

describe('planDrop', () => {
  it('sends one STEP file to the mode dialog, whatever its case', () => {
    expect(planDrop([fileOf('bracket.step', [1])])).toEqual({ kind: 'step', file: expect.objectContaining({ name: 'bracket.step' }) })
    expect(planDrop([fileOf('Bracket.STP', [1])])?.kind).toBe('step')
  })

  it('sends one other file down the single-file gesture', () => {
    expect(planDrop([fileOf('widget.yaml', [1])])).toEqual({ kind: 'file', file: expect.objectContaining({ name: 'widget.yaml' }) })
  })

  it('makes a bag of two or more files, STEP among them included', () => {
    const files = [fileOf('a.yaml', [1]), fileOf('b.step', [2]), fileOf('c.txt', [3])]
    const plan = planDrop(files)
    expect(plan?.kind).toBe('bag')
    expect(plan?.kind === 'bag' && plan.files.map(file => file.name)).toEqual(['a.yaml', 'b.step', 'c.txt'])
  })

  it('answers nothing for an empty list', () => {
    expect(planDrop([])).toBeNull()
  })
})

describe('bagFromFiles', () => {
  it('reads each file once and preserves its name and bytes', async () => {
    const first = fileOf('a.yaml', 'first')
    const second = fileOf('b.txt', [7, 8, 9])
    const firstRead = vi.spyOn(first, 'arrayBuffer')
    const secondRead = vi.spyOn(second, 'arrayBuffer')

    const bag = await bagFromFiles([first, second])

    expect(firstRead).toHaveBeenCalledTimes(1)
    expect(secondRead).toHaveBeenCalledTimes(1)
    expect(bag.items.map(item => item.path)).toEqual(['a.yaml', 'b.txt'])
    expect(textOf(bag.items[0]!.bytes)).toBe('first')
    expect(Array.from(bag.items[1]!.bytes)).toEqual([7, 8, 9])
  })

  it('keeps duplicate basenames apart and both payloads intact', async () => {
    const bag = await bagFromFiles([
      fileOf('plate.yaml', 'one'),
      fileOf('plate.yaml', 'two'),
      fileOf('plate.yaml', 'three'),
    ])

    expect(bag.items.map(item => item.path)).toEqual([
      'plate.yaml',
      'plate (2).yaml',
      'plate (3).yaml',
    ])
    expect(bag.items.map(item => textOf(item.bytes))).toEqual(['one', 'two', 'three'])
  })
})

describe('dropContents', () => {
  it('reads items so a folder is named and its files are kept', () => {
    const first = fileOf('a.yaml', [1])
    const second = fileOf('b.step', [2])
    const dataTransfer = {
      items: [
        { kind: 'file', getAsFile: () => first, webkitGetAsEntry: () => ({ isDirectory: false, name: 'a.yaml' }) },
        { kind: 'file', getAsFile: () => second, webkitGetAsEntry: () => ({ isDirectory: false, name: 'b.step' }) },
        { kind: 'file', getAsFile: () => null, webkitGetAsEntry: () => ({ isDirectory: true, name: 'cad' }) },
      ],
    } as unknown as DataTransfer

    const contents = dropContents(dataTransfer)

    expect(contents.files.map(file => file.name)).toEqual(['a.yaml', 'b.step'])
    expect(contents.directories).toEqual(['cad'])
  })

  it('falls back to dataTransfer.files when there are no items', () => {
    const only = fileOf('notes.txt', 'hi')
    const dataTransfer = { files: [only] } as unknown as DataTransfer

    const contents = dropContents(dataTransfer)

    expect(contents.files).toEqual([only])
    expect(contents.directories).toEqual([])
  })

  it('is empty for a missing DataTransfer', () => {
    expect(dropContents(null)).toEqual({ files: [], directories: [] })
  })
})
