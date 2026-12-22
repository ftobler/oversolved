// @vitest-environment jsdom
// The Drawing Dimension tool's gesture against a real drawing session: pick
// anchors or a circle, preview the dimension at the text point, replace the
// preview when the kind changes, and bank one undo entry for the gesture.

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { act } from '@testing-library/react'
import type { DrawingSnapResult } from '@/drawing/engine'
import { installDrawingWasm } from '@/drawing/engine'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import {
  DIMENSION_HANGING_PROMPT,
  DIMENSION_PICK_PROMPT,
  DIMENSION_PICK_SECOND_PROMPT,
  DIMENSION_PLACING_PROMPT,
} from '../useDimensionTool'
import { lineResult, mount, newSession } from './dimensionToolFixtures'

const wasm = loadDocWasmNode()

describe('useDimensionTool', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it('previews two line picks and commits one add dimension entry', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    session.handle.anchorAt = pick => {
      if (pick === 'e:v1:a') return lineResult('v1', 'edge-a', [100, 100])
      if (pick === 'e:v1:b') return lineResult('v1', 'edge-b', [200, 100])
      return null
    }
    const beginPreview = vi.spyOn(session, 'beginPreview')
    const preview = vi.spyOn(session, 'preview')
    const commitPreview = vi.spyOn(session, 'commitPreview')
    const { result, closeEdit, beginEdit, reject } = mount(session)

    act(() => { expect(result.current.start()).toBe(true) })
    expect(result.current.mode).toBe(true)
    expect(result.current.prompt).toBe(DIMENSION_PICK_PROMPT)

    // A point alone measures nothing: no preview yet.
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    expect(result.current.picked).toBe(true)
    expect(result.current.placing).toBe(false)
    expect(result.current.prompt).toBe(DIMENSION_PICK_SECOND_PROMPT)
    expect(beginPreview).not.toHaveBeenCalled()

    // The second point hangs the pair's dimension at the pick point at once.
    act(() => result.current.onAnchorPick('e:v1:b', [200, 100]))
    expect(result.current.mode).toBe(false)
    expect(result.current.placing).toBe(true)
    expect(result.current.prompt).toBe(DIMENSION_PLACING_PROMPT)
    expect(beginPreview).toHaveBeenCalledTimes(1)

    act(() => result.current.onTextMove([150, 140]))
    expect(preview).toHaveBeenCalledWith({
      type: 'add_dimension',
      view: '@v1',
      kind: 'linear', along: 'view_x',
      a: { ref: 'edge-a', role: 'mid' },
      b: { ref: 'edge-b', role: 'mid' },
      text_at: [50, 40],
    })
    expect(session.history().undo).toHaveLength(undoBefore)
    expect(session.doc().features.filter(feature => feature.kind === 'dimension')).toHaveLength(1)

    act(() => result.current.onPlace([150, 140]))
    expect(commitPreview).toHaveBeenCalledWith(expect.any(String), 'add dimension')
    expect(session.history().undo).toHaveLength(undoBefore + 1)
    expect(session.history().undo.at(-1)).toBe('add dimension')
    expect(session.doc().features.filter(feature => feature.kind === 'dimension')).toHaveLength(1)
    // The new dimension's card opens and the tool waits for the next one.
    const placed = session.doc().features.find(feature => feature.kind === 'dimension')!
    expect(beginEdit).toHaveBeenCalledExactlyOnceWith(placed.id)
    expect(reject).not.toHaveBeenCalled()
    expect(result.current.mode).toBe(true)
    expect(result.current.placing).toBe(false)
    expect(result.current.armedPicks).toEqual([])
    expect(result.current.prompt).toBe(DIMENSION_PICK_PROMPT)

    // Only the first pick of the next dimension commits that card.
    closeEdit.mockClear()
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    expect(closeEdit).toHaveBeenCalledExactlyOnceWith(true)
    act(() => result.current.onAnchorPick('e:v1:b', [200, 100]))
    expect(closeEdit).toHaveBeenCalledTimes(1)
  })

  it('arms diameter at once from a circle pick', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    session.handle.anchorAt = pick => pick === 'e:v1:hole'
      ? {
          anchor: { ref: 'hole', role: 'whole' },
          view: 'v1',
          source: 'part-1',
          generation: 'g1',
          shape: 'circle',
          origin: [100, 100],
        }
      : null
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:hole', [100, 100]))
    // It hangs at once and still takes a second element.
    expect(result.current.mode).toBe(true)
    expect(result.current.placing).toBe(true)
    expect(result.current.prompt).toBe(DIMENSION_HANGING_PROMPT)

    act(() => result.current.onTextMove([130, 120]))
    act(() => result.current.onAnchorPick(null, [130, 120]))
    const dimension = session.doc().features.find(feature => feature.kind === 'dimension')
    expect(dimension?.kind).toBe('dimension')
    if (dimension?.kind !== 'dimension') return
    expect(dimension.dimension.kind).toBe('diameter')
    expect(session.history().undo).toHaveLength(undoBefore + 1)
    expect(session.history().undo.at(-1)).toBe('add dimension')
  })

  it('arms radius at once from an arc pick', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    session.handle.anchorAt = pick => pick === 'e:v1:fillet'
      ? {
          anchor: { ref: 'fillet', role: 'whole' },
          view: 'v1',
          source: 'part-1',
          generation: 'g1',
          shape: 'arc',
          origin: [100, 100],
        }
      : null
    const preview = vi.spyOn(session, 'preview')
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:fillet', [100, 100]))
    expect(result.current.mode).toBe(true)
    expect(result.current.placing).toBe(true)
    expect(result.current.prompt).toBe(DIMENSION_HANGING_PROMPT)

    act(() => result.current.onTextMove([130, 120]))
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({
      type: 'add_dimension',
      kind: 'radius',
      a: { ref: 'fillet', role: 'whole' },
    }))
    act(() => result.current.onAnchorPick(null, [130, 120]))
    const dimension = session.doc().features.find(feature => feature.kind === 'dimension')
    expect(dimension?.kind).toBe('dimension')
    if (dimension?.kind !== 'dimension') return
    expect(dimension.dimension.kind).toBe('radius')
    expect(session.history().undo).toHaveLength(undoBefore + 1)
    expect(session.history().undo.at(-1)).toBe('add dimension')
  })

  it('arms a diameter from an oblique circle and a radius from an oblique arc in a 3D-default view', () => {
    for (const [shape, kind] of [['ellipse', 'diameter'], ['ellipse_arc', 'radius']] as const) {
      const session = newSession()
      session.handle.anchorAt = pick => pick === 'e:v1:rim'
        ? {
            anchor: { ref: 'rim', role: 'whole' },
            view: 'v1',
            source: 'part-1',
            generation: 'g1',
            shape,
            point: [100, 100],
            space_default: '3d',
            origin: [100, 100],
          }
        : null
      const preview = vi.spyOn(session, 'preview')
      const { result, reject, unmount } = mount(session)

      act(() => result.current.start())
      act(() => result.current.onAnchorPick('e:v1:rim', [100, 100]))
      expect(reject).not.toHaveBeenCalled()
      expect(result.current.placing).toBe(true)
      act(() => result.current.onTextMove([130, 120]))
      expect(preview).toHaveBeenCalledWith(expect.objectContaining({
        type: 'add_dimension',
        kind,
        a: { ref: 'rim', role: 'whole' },
      }))
      unmount()
    }
  })

  it('rejects an oblique circle radial pick in a 2D-default view', () => {
    for (const [shape, message] of [
      ['ellipse', 'Diameter needs the circle seen face on in this view'],
      ['ellipse_arc', 'Radius needs the circle seen face on in this view'],
    ] as const) {
      const session = newSession()
      session.handle.anchorAt = pick => pick === 'e:v1:rim'
        ? {
            anchor: { ref: 'rim', role: 'whole' },
            view: 'v1',
            source: 'part-1',
            generation: 'g1',
            shape,
            point: [100, 100],
            space_default: '2d',
            origin: [100, 100],
          }
        : null
      const preview = vi.spyOn(session, 'preview')
      const { result, reject, seedAnchors, unmount } = mount(session)

      act(() => result.current.start())
      act(() => result.current.onAnchorPick('e:v1:rim', [100, 100]))
      expect(reject).toHaveBeenCalledWith(message)
      expect(result.current.placing).toBe(false)
      expect(seedAnchors).not.toHaveBeenCalled()
      act(() => result.current.onTextMove([130, 120]))
      expect(preview).not.toHaveBeenCalled()
      unmount()
    }
  })

  it('takes an ellipse second pick as the second anchor', () => {
    const session = newSession()
    session.handle.anchorAt = pick => {
      if (pick === 'e:v1:a') return lineResult('v1', 'edge-a', [100, 100])
      if (pick === 'e:v1:rim') {
        return {
          anchor: { ref: 'rim', role: 'whole' },
          view: 'v1',
          source: 'part-1',
          generation: 'g1',
          shape: 'ellipse',
          point: [150, 100],
          origin: [100, 100],
        }
      }
      return null
    }
    const { result, reject, seedAnchors } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    expect(result.current.picked).toBe(true)
    act(() => result.current.onAnchorPick('e:v1:rim', [150, 100]))
    expect(reject).not.toHaveBeenCalled()
    expect(seedAnchors).toHaveBeenCalledTimes(2)
    expect(result.current.placing).toBe(true)
  })

  it('re-picks a dimension anchor onto an ellipse when the dimension measures in 3D', () => {
    const session = newSession()
    const added = session.execute({
      type: 'add_dimension', id: 'd1', view: '@v1', kind: 'diameter',
      a: { ref: 'q1', role: 'whole' }, text_at: [50, 20],
    })
    expect(added.ok).toBe(true)
    const forced = session.execute({
      type: 'set_dimension_field', target: '@d1', field: 'space', value: '3d',
    })
    expect(forced.ok).toBe(true)
    const execute = vi.spyOn(session, 'execute')
    session.handle.anchorAt = pick => pick === 'e:v1:rim'
      ? {
          anchor: { ref: 'rim', role: 'whole' },
          view: 'v1',
          source: 'part-1',
          generation: 'g1',
          shape: 'ellipse',
          space_default: '2d',
          origin: [100, 100],
        }
      : null
    const { result, reject, seedAnchors } = mount(session)

    act(() => result.current.startRepick('dimension', 'd1', 'v1'))
    act(() => result.current.onAnchorPick('e:v1:rim', [100, 100]))
    expect(reject).not.toHaveBeenCalled()
    expect(execute).toHaveBeenCalledWith(expect.objectContaining({ type: 'reattach_anchor', target: '@d1' }))
    expect(seedAnchors).toHaveBeenCalledTimes(1)
    expect(result.current.repick).toBeNull()
    const dimension = session.doc().features.find(feature => feature.kind === 'dimension')
    expect(dimension?.kind).toBe('dimension')
    if (dimension?.kind !== 'dimension') return
    expect(dimension.dimension.a).toEqual({ ref: 'rim', role: 'whole' })
  })

  it('rejects a radial re-pick onto an ellipse in a 2D view', () => {
    const session = newSession()
    const added = session.execute({
      type: 'add_dimension', id: 'd1', view: '@v1', kind: 'diameter',
      a: { ref: 'q1', role: 'whole' }, text_at: [50, 20],
    })
    expect(added.ok).toBe(true)
    const execute = vi.spyOn(session, 'execute')
    session.handle.anchorAt = pick => pick === 'e:v1:rim'
      ? {
          anchor: { ref: 'rim', role: 'whole' },
          view: 'v1',
          source: 'part-1',
          generation: 'g1',
          shape: 'ellipse',
          space_default: '2d',
          origin: [100, 100],
        }
      : null
    const { result, reject, seedAnchors } = mount(session)

    act(() => result.current.startRepick('dimension', 'd1', 'v1'))
    act(() => result.current.onAnchorPick('e:v1:rim', [100, 100]))
    expect(reject).toHaveBeenCalledWith('Diameter needs the circle seen face on in this view')
    expect(execute).not.toHaveBeenCalled()
    expect(seedAnchors).not.toHaveBeenCalled()
    expect(result.current.repick).not.toBeNull()
  })

  it('inserts the kind and model direction the engine reads from the text point in an axonometric view', () => {
    const session = newSession()
    const iso = { space_default: '3d' as const }
    session.handle.anchorAt = pick => {
      if (pick === 'e:v1:a') return lineResult('v1', 'edge-a', [100, 100], [100, 100], iso)
      if (pick === 'e:v1:b') return lineResult('v1', 'edge-b', [200, 100], [100, 100], iso)
      return null
    }
    // An axonometric answer: model Z, which no sheet axis names.
    const kindAt = vi.fn(() => ({ kind: 'linear' as const, along: [0, 0, 1] as [number, number, number] }))
    session.handle.dimensionKindAt = kindAt
    const preview = vi.spyOn(session, 'preview')
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    act(() => result.current.onAnchorPick('e:v1:b', [200, 100]))
    act(() => result.current.onTextMove([150, 140]))
    expect(kindAt).toHaveBeenCalledWith(
      'v1', { ref: 'edge-a', role: 'mid' }, { ref: 'edge-b', role: 'mid' }, 150, 140,
    )
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({
      type: 'add_dimension', kind: 'linear', along: [0, 0, 1],
    }))
    act(() => result.current.onPlace([150, 140]))
    const dimension = session.doc().features.find(feature => feature.kind === 'dimension')
    if (dimension?.kind !== 'dimension') throw new Error('no dimension')
    expect(dimension.dimension.along).toEqual([0, 0, 1])
  })

  it('hangs one line pick at once and commits it on the next empty click as one entry', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    const start: [number, number] = [100, 100]
    const end: [number, number] = [200, 157.735]  // about 30 degrees
    const mid: [number, number] = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]
    session.handle.anchorAt = pick => pick === 'e:v1:a'
      ? lineResult('v1', 'edge-a', mid, [100, 100], {
          anchor: { ref: 'edge-a', role: 'whole' },
          span: [start, end],
        })
      : null
    const preview = vi.spyOn(session, 'preview')
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:a', mid))
    // No empty click is needed: the length already hangs at the pick point.
    expect(result.current.picked).toBe(true)
    expect(result.current.mode).toBe(true)
    expect(result.current.placing).toBe(true)
    expect(result.current.prompt).toBe(DIMENSION_HANGING_PROMPT)
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ type: 'add_dimension', kind: 'aligned' }))
    expect(session.doc().features.filter(feature => feature.kind === 'dimension')).toHaveLength(1)

    // Inside the edge's box (here along it) reads aligned.
    act(() => result.current.onTextMove([180, 146]))
    act(() => result.current.onAnchorPick(null, [180, 146]))
    const dimension = session.doc().features.find(feature => feature.kind === 'dimension')
    expect(dimension?.kind).toBe('dimension')
    if (dimension?.kind !== 'dimension') return
    expect(dimension.dimension.kind).toBe('aligned')
    expect(dimension.dimension.a).toEqual({ ref: 'edge-a', role: 'whole' })
    expect(dimension.dimension.b).toBeUndefined()
    expect(session.history().undo).toHaveLength(undoBefore + 1)
    expect(session.history().undo.at(-1)).toBe('add dimension')
  })

  it('opens linear along the view x with the text above one slanted line', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    const start: [number, number] = [100, 100]
    const end: [number, number] = [200, 157.735]  // about 30 degrees
    const mid: [number, number] = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]
    session.handle.anchorAt = pick => pick === 'e:v1:a'
      ? lineResult('v1', 'edge-a', mid, [100, 100], {
          anchor: { ref: 'edge-a', role: 'whole' },
          span: [start, end],
        })
      : null
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:a', mid))
    expect(result.current.placing).toBe(true)

    // Straight off the edge's box on the low side reads horizontal linear.
    act(() => result.current.onTextMove([150, 90]))
    act(() => result.current.onAnchorPick(null, [150, 90]))
    const dimension = session.doc().features.find(feature => feature.kind === 'dimension')
    expect(dimension?.kind).toBe('dimension')
    if (dimension?.kind !== 'dimension') return
    expect(dimension.dimension.kind).toBe('linear')
    // With no projection to judge it, the sheet rule names the view's x, which
    // the front view stores as model X.
    expect(dimension.dimension.along).toEqual([1, 0, 0])
    expect(dimension.dimension.a).toEqual({ ref: 'edge-a', role: 'whole' })
    expect(dimension.dimension.b).toBeUndefined()
    expect(session.history().undo).toHaveLength(undoBefore + 1)
    expect(session.history().undo.at(-1)).toBe('add dimension')
  })

  it('refuses a second pick in another view with the first view label', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    session.handle.anchorAt = pick => {
      if (pick === 'e:v1:a') return lineResult('v1', 'edge-a', [100, 100])
      if (pick === 'e:v2:b') return lineResult('v2', 'edge-b', [200, 100], [280, 100])
      if (pick === 'e:v1:b') return lineResult('v1', 'edge-b', [200, 100])
      return null
    }
    const { result, reject } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    act(() => result.current.onAnchorPick('e:v2:b', [200, 100]))
    expect(reject).toHaveBeenCalledWith('A dimension stays in one view: pick in Base view 1.')
    expect(result.current.picked).toBe(true)
    expect(result.current.mode).toBe(true)
    expect(session.doc().features.filter(feature => feature.kind === 'dimension')).toHaveLength(0)
    expect(session.history().undo).toHaveLength(undoBefore)

    act(() => result.current.onAnchorPick('e:v1:b', [200, 100]))
    expect(result.current.placing).toBe(true)
  })

  it('drops an open preview on cancel and reports whether it was active', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    session.handle.anchorAt = pick => {
      if (pick === 'e:v1:a') return lineResult('v1', 'edge-a', [100, 100])
      if (pick === 'e:v1:b') return lineResult('v1', 'edge-b', [200, 100])
      return null
    }
    const cancelPreview = vi.spyOn(session, 'cancelPreview')
    const { result } = mount(session)

    let wasActive = true
    act(() => { wasActive = result.current.cancel() })
    expect(wasActive).toBe(false)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    act(() => result.current.onAnchorPick('e:v1:b', [200, 100]))
    act(() => result.current.onTextMove([150, 140]))
    expect(session.doc().features.filter(feature => feature.kind === 'dimension')).toHaveLength(1)

    act(() => { wasActive = result.current.cancel() })
    expect(wasActive).toBe(true)
    expect(cancelPreview).toHaveBeenCalled()
    expect(session.doc().features.filter(feature => feature.kind === 'dimension')).toHaveLength(0)
    expect(session.history().undo).toHaveLength(undoBefore)
    expect(result.current.active).toBe(false)

    act(() => { wasActive = result.current.cancel() })
    expect(wasActive).toBe(false)
  })

  it('replaces the preview when a text move changes the kind and still banks one entry', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    session.handle.anchorAt = pick => {
      if (pick === 'e:v1:a') return lineResult('v1', 'edge-a', [100, 100])
      if (pick === 'e:v1:b') return lineResult('v1', 'edge-b', [200, 100])
      return null
    }
    const beginPreview = vi.spyOn(session, 'beginPreview')
    const preview = vi.spyOn(session, 'preview')
    const cancelPreview = vi.spyOn(session, 'cancelPreview')
    const commitPreview = vi.spyOn(session, 'commitPreview')
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    act(() => result.current.onAnchorPick('e:v1:b', [200, 100]))
    // A horizontal pair read diagonally is aligned; the perpendicular point
    // replaces that preview with linear along the view x.
    act(() => result.current.onTextMove([240, 105]))
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({
      type: 'add_dimension',
      kind: 'aligned',
    }))
    act(() => result.current.onTextMove([150, 140]))
    expect(beginPreview).toHaveBeenCalledTimes(2)
    expect(cancelPreview).toHaveBeenCalledTimes(1)
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({
      type: 'add_dimension',
      kind: 'linear', along: 'view_x',
    }))
    expect(session.history().undo).toHaveLength(undoBefore)

    act(() => result.current.onPlace([150, 140]))
    expect(commitPreview).toHaveBeenCalledTimes(1)
    expect(commitPreview).toHaveBeenCalledWith(expect.any(String), 'add dimension')
    expect(session.history().undo).toHaveLength(undoBefore + 1)
    expect(session.history().undo.at(-1)).toBe('add dimension')
    expect(session.doc().features.filter(feature => feature.kind === 'dimension')).toHaveLength(1)
    const dimension = session.doc().features.find(feature => feature.kind === 'dimension')
    expect(dimension?.kind).toBe('dimension')
    if (dimension?.kind !== 'dimension') return
    expect(dimension.dimension.kind).toBe('linear')
  })

  it('resolves anchor hover through anchorAt and clears it on a miss or leaving the pick mode', () => {
    const session = newSession()
    session.handle.anchorAt = pick => {
      if (pick === 'e:v1:a') return lineResult('v1', 'edge-a', [100, 100])
      if (pick === 'e:v1:b') return lineResult('v1', 'edge-b', [200, 100])
      return null
    }
    const { result } = mount(session)
    act(() => result.current.start())

    act(() => result.current.onAnchorHover('e:v1:a', [100, 100]))
    expect(result.current.anchorHover?.pick).toBe('e:v1:a')
    expect(result.current.anchorHover?.result.anchor).toEqual({ ref: 'edge-a', role: 'mid' })

    act(() => result.current.onAnchorHover('t:s1:title', [0, 0]))
    expect(result.current.anchorHover).toBeNull()

    act(() => result.current.onAnchorHover('e:v1:a', [100, 100]))
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    act(() => result.current.onAnchorPick('e:v1:b', [200, 100]))
    expect(result.current.placing).toBe(true)
    expect(result.current.anchorHover).toBeNull()

    act(() => result.current.cancel())
  })

  it('keeps both picks lit until commit or cancel', () => {
    const session = newSession()
    session.handle.anchorAt = pick => {
      if (pick === 'e:v1:a') return lineResult('v1', 'edge-a', [100, 100])
      if (pick === 'e:v1:b') return lineResult('v1', 'edge-b', [200, 100])
      return null
    }
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    expect(result.current.armedPicks).toEqual(['e:v1:a'])
    act(() => result.current.onAnchorPick('e:v1:b', [200, 100]))
    expect(result.current.placing).toBe(true)
    expect(result.current.armedPicks).toEqual(['e:v1:a', 'e:v1:b'])
    act(() => result.current.onTextMove([150, 140]))
    act(() => result.current.onPlace([150, 140]))
    expect(result.current.armedPicks).toEqual([])

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    expect(result.current.armedPicks).toEqual(['e:v1:a'])
    act(() => result.current.cancel())
    expect(result.current.armedPicks).toEqual([])
  })

  it('accepts an arc shape as a centre-mark re-pick fallback', () => {
    const session = newSession()
    const added = session.execute({
      type: 'add_centre_mark', id: 'm1', view: '@v1',
      anchor: { ref: 'q1', role: 'center' },
    })
    expect(added.ok).toBe(true)
    const execute = vi.spyOn(session, 'execute')
    session.handle.anchorAt = pick => pick === 'e:v1:fillet'
      ? {
          anchor: { ref: 'fillet', role: 'whole' },
          view: 'v1',
          source: 'part-1',
          generation: 'g1',
          shape: 'arc',
          origin: [100, 100],
        }
      : null
    const { result } = mount(session)

    act(() => result.current.startRepick('centre_mark', 'm1', 'v1'))
    act(() => result.current.onAnchorPick('e:v1:fillet', [100, 100]))
    expect(execute).toHaveBeenCalledWith({
      type: 'reattach_anchor',
      target: '@m1',
      anchor: { ref: 'fillet', role: 'center' },
    })
  })

  it('resolves hover during a re-pick and clears it when the re-pick ends', () => {
    const session = newSession()
    session.handle.anchorAt = pick => pick === 'e:v1:a'
      ? lineResult('v1', 'edge-a', [100, 100])
      : pick === 'e:v1:hole'
        ? {
            anchor: { ref: 'hole', role: 'whole' },
            view: 'v1',
            source: 'part-1',
            generation: 'g1',
            shape: 'circle',
            origin: [100, 100],
          }
        : null
    const { result } = mount(session)

    act(() => result.current.startRepick('dimension', 'd1', 'v1', 'a'))
    act(() => result.current.onAnchorHover('e:v1:a', [100, 100]))
    expect(result.current.anchorHover?.pick).toBe('e:v1:a')
    act(() => result.current.cancel())
    expect(result.current.anchorHover).toBeNull()

    act(() => result.current.startRepick('centre_mark', 'm1', 'v1'))
    act(() => result.current.onAnchorHover('e:v1:a', [100, 100]))
    expect(result.current.anchorHover).toBeNull()
    act(() => result.current.onAnchorHover('e:v1:hole', [100, 100]))
    expect(result.current.anchorHover?.pick).toBe('e:v1:hole')
    act(() => result.current.cancel())
    expect(result.current.anchorHover).toBeNull()
  })

  it('snaps a placement move, writes the snapped text_at and clears the guide on commit', () => {
    const session = newSession()
    const undoBefore = session.history().undo.length
    session.handle.anchorAt = pick => {
      if (pick === 'e:v1:a') return lineResult('v1', 'edge-a', [100, 100])
      if (pick === 'e:v1:b') return lineResult('v1', 'edge-b', [200, 100])
      return null
    }
    const snap = vi.fn((): DrawingSnapResult => ({
      at: [150, 145],
      kind: 'grid',
      guide: [[150, 143], [150, 147]],
      centre_guide: null,
    }))
    session.handle.snapDimensionText = snap
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    act(() => result.current.onAnchorPick('e:v1:b', [200, 100]))
    act(() => result.current.onTextMove([150, 140], { alt: false, mmPerPx: 0.25 }))

    expect(snap).toHaveBeenCalledWith(expect.any(String), 150, 140, expect.closeTo(2, 9))
    expect(result.current.snapGuide?.kind).toBe('grid')
    // The snap shows only as the canvas guide: the hook publishes no label
    // for a status pill.
    expect('snapLabel' in result.current).toBe(false)
    let dimension = session.doc().features.find(feature => feature.kind === 'dimension')
    expect(dimension?.kind).toBe('dimension')
    if (dimension?.kind === 'dimension') expect(dimension.dimension.text_at).toEqual([50, 45])

    act(() => result.current.onPlace([150, 140], { alt: false, mmPerPx: 0.25 }))
    expect(result.current.snapGuide).toBeNull()
    dimension = session.doc().features.find(feature => feature.kind === 'dimension')
    expect(dimension?.kind).toBe('dimension')
    if (dimension?.kind === 'dimension') expect(dimension.dimension.text_at).toEqual([50, 45])
    expect(session.history().undo).toHaveLength(undoBefore + 1)
    expect(session.history().undo.at(-1)).toBe('add dimension')
  })

  it('writes a centred text_at and keeps the guide when only the centre snapped', () => {
    const session = newSession()
    session.handle.anchorAt = pick => {
      if (pick === 'e:v1:a') return lineResult('v1', 'edge-a', [100, 100])
      if (pick === 'e:v1:b') return lineResult('v1', 'edge-b', [200, 100])
      return null
    }
    // The offset stays free; the along axis lands on the anchors' midpoint.
    session.handle.snapDimensionText = vi.fn((): DrawingSnapResult => ({
      at: [150, 137],
      kind: null,
      guide: null,
      centre_guide: [[150, 135], [150, 139]],
    }))
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    act(() => result.current.onAnchorPick('e:v1:b', [200, 100]))
    act(() => result.current.onTextMove([148, 137], { alt: false, mmPerPx: 0.25 }))

    expect(result.current.snapGuide?.centre_guide).toEqual([[150, 135], [150, 139]])
    const dimension = session.doc().features.find(feature => feature.kind === 'dimension')
    expect(dimension?.kind).toBe('dimension')
    if (dimension?.kind === 'dimension') expect(dimension.dimension.text_at).toEqual([50, 37])
  })

  it('writes the raw point while Alt is held and clears the guide', () => {
    const session = newSession()
    session.handle.anchorAt = pick => {
      if (pick === 'e:v1:a') return lineResult('v1', 'edge-a', [100, 100])
      if (pick === 'e:v1:b') return lineResult('v1', 'edge-b', [200, 100])
      return null
    }
    const snap = vi.fn((): DrawingSnapResult => ({
      at: [150, 145],
      kind: 'grid',
      guide: [[150, 143], [150, 147]],
      centre_guide: null,
    }))
    session.handle.snapDimensionText = snap
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    act(() => result.current.onAnchorPick('e:v1:b', [200, 100]))
    act(() => result.current.onTextMove([150, 140], { alt: false, mmPerPx: 0.25 }))
    expect(result.current.snapGuide).not.toBeNull()
    expect(snap).toHaveBeenCalledTimes(1)

    act(() => result.current.onTextMove([150, 140], { alt: true, mmPerPx: 0.25 }))
    expect(snap).toHaveBeenCalledTimes(1)
    expect(result.current.snapGuide).toBeNull()
    act(() => result.current.onPlace([150, 140], { alt: true, mmPerPx: 0.25 }))
    const dimension = session.doc().features.find(feature => feature.kind === 'dimension')
    expect(dimension?.kind).toBe('dimension')
    if (dimension?.kind === 'dimension') expect(dimension.dimension.text_at).toEqual([50, 40])
  })

  it('keeps the kind decided from the raw point when the snap crosses a kind boundary', () => {
    const session = newSession()
    session.handle.anchorAt = pick => {
      if (pick === 'e:v1:a') return lineResult('v1', 'edge-a', [100, 100])
      if (pick === 'e:v1:b') return lineResult('v1', 'edge-b', [200, 100])
      return null
    }
    session.handle.snapDimensionText = vi.fn((): DrawingSnapResult => ({
      at: [190, 90],
      kind: { align: { other: 'd2' } },
      guide: [[190, 100], [190, 90]],
      centre_guide: null,
    }))
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    act(() => result.current.onAnchorPick('e:v1:b', [200, 100]))
    // The raw point reads linear (above the midpoint); the snapped point
    // [190, 90] would read aligned. The raw point decides.
    act(() => result.current.onTextMove([190, 160], { alt: false, mmPerPx: 0.25 }))
    const dimension = session.doc().features.find(feature => feature.kind === 'dimension')
    expect(dimension?.kind).toBe('dimension')
    if (dimension?.kind !== 'dimension') return
    expect(dimension.dimension.kind).toBe('linear')
    expect(dimension.dimension.text_at).toEqual([90, -10])
  })

  it('snaps an existing dimension drag, keeps the grab offset and banks one entry', () => {
    const session = newSession()
    const added = session.execute({
      type: 'add_dimension', id: 'd1', view: '@v1', kind: 'linear', along: 'view_x',
      a: { ref: 'edge-a', role: 'mid' }, b: { ref: 'edge-b', role: 'mid' },
      text_at: [50, 40],
    })
    expect(added.ok).toBe(true)
    const undoBefore = session.history().undo.length
    const snap = vi.fn((): DrawingSnapResult => ({
      at: [220, 225],
      kind: 'grid',
      guide: [[218, 225], [222, 225]],
      centre_guide: null,
    }))
    session.handle.snapDimensionText = snap
    const { result } = mount(session)

    // The grab offset is ten millimetres from the text on both axes.
    act(() => result.current.onDragStart('d1', [200, 210]))
    act(() => result.current.onDragMove([215, 218], { alt: false, mmPerPx: 0.5 }))
    expect(snap).toHaveBeenCalledWith('d1', 225, 228, 4)
    expect(result.current.snapGuide).not.toBeNull()
    let dimension = session.doc().features.find(feature => feature.kind === 'dimension')
    expect(dimension?.kind).toBe('dimension')
    if (dimension?.kind === 'dimension') expect(dimension.dimension.text_at).toEqual([60, 45])

    act(() => result.current.onDragEnd(true))
    expect(result.current.snapGuide).toBeNull()
    dimension = session.doc().features.find(feature => feature.kind === 'dimension')
    expect(dimension?.kind).toBe('dimension')
    if (dimension?.kind === 'dimension') expect(dimension.dimension.text_at).toEqual([60, 45])
    expect(session.history().undo).toHaveLength(undoBefore + 1)
    expect(session.history().undo.at(-1)).toBe('move dimension text')
  })

  it('clears the snap guide on cancel', () => {
    const session = newSession()
    session.handle.anchorAt = pick => {
      if (pick === 'e:v1:a') return lineResult('v1', 'edge-a', [100, 100])
      if (pick === 'e:v1:b') return lineResult('v1', 'edge-b', [200, 100])
      return null
    }
    session.handle.snapDimensionText = vi.fn((): DrawingSnapResult => ({
      at: [150, 145],
      kind: 'grid',
      guide: [[150, 143], [150, 147]],
      centre_guide: null,
    }))
    const { result } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    act(() => result.current.onAnchorPick('e:v1:b', [200, 100]))
    act(() => result.current.onTextMove([150, 140], { alt: false, mmPerPx: 0.25 }))
    expect(result.current.snapGuide).not.toBeNull()
    act(() => { result.current.cancel() })
    expect(result.current.snapGuide).toBeNull()
  })

  it('keeps the first pick and clears the hover when the preview add is refused', () => {
    const session = newSession()
    session.handle.anchorAt = pick => {
      if (pick === 'e:v1:a') return lineResult('v1', 'edge-a', [100, 100])
      if (pick === 'e:v1:b') return lineResult('v1', 'edge-b', [200, 100])
      return null
    }
    const preview = vi.spyOn(session, 'preview').mockReturnValueOnce({
      ok: false,
      code: 'refused',
      message: 'That dimension cannot be placed.',
    })
    const cancelPreview = vi.spyOn(session, 'cancelPreview')
    const { result, reject } = mount(session)

    act(() => result.current.start())
    act(() => result.current.onAnchorHover('e:v1:a', [100, 100]))
    act(() => result.current.onAnchorPick('e:v1:a', [100, 100]))
    expect(result.current.armedPicks).toEqual(['e:v1:a'])

    // The second pick opens the preview at once, which the engine refuses.
    act(() => result.current.onAnchorPick('e:v1:b', [200, 100]))
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ type: 'add_dimension' }))
    expect(cancelPreview).toHaveBeenCalledTimes(1)
    expect(reject).toHaveBeenCalledWith('That dimension cannot be placed.')
    expect(result.current.placing).toBe(false)
    // The point stays collected, waiting for another second element.
    expect(result.current.armedPicks).toEqual(['e:v1:a'])
    expect(result.current.prompt).toBe(DIMENSION_PICK_SECOND_PROMPT)
    expect(result.current.anchorHover).toBeNull()
    expect(result.current.mode).toBe(true)
  })
})
