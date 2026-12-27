// @vitest-environment jsdom
//
// The viewport selection hue (RECONCILE, 2026-12-05): a pick is pink while a
// feature edit is open, since it feeds that edit and becomes one of its chips;
// inside a sketch it is the preview violet (the sketch's picks are not chips);
// outside edits it is orange. Selection marks reach the screen as their token,
// past the output tone mapping. All of it is pinned here on constants, pure
// functions and the two store hooks, so none of it needs a canvas.
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, renderHook } from '@testing-library/react'
import * as THREE from 'three'
import {
  COLOR_ANCHOR_HOVER_ACCENT, COLOR_CONSTRAINT_HOVER, COLOR_ERROR, COLOR_HINT,
  COLOR_HOVER, COLOR_MATE_REF_B, COLOR_PART_EDGE_SEL, COLOR_PART_REMOVED,
  COLOR_PREVIEW_EDGE, COLOR_SELECTED, COLOR_SELECTED_EDITING, COLOR_SELECTED_SKETCH,
  HINT_COLOR_MIN_DISTANCE, REMOVED_COLOR_MIN_DISTANCE, selectionColor,
} from '@/components/Geometry3D/constants'
import { PART_COLOR_PALETTE } from '@/utils/core/partColors'
import { usePartSelectionColor } from '@/components/Geometry3D/partSelectionColor'
import { useAssemblySelectionColor } from '@/components/Viewport/assembly/assemblySelectionColor'
import { markColor, useMarkColor } from '@/components/Viewport/markColor'
import { useViewOptionsStore } from '@/stores/viewOptionsStore'
import { hexSrgb, linearForOutput, outputSrgb, type Rgb } from '@/components/Viewport/viewportColor'
import { useEditorState } from '@/hooks/useEditorState'
import { useAssemblyStore } from '@/stores/assemblyStore'

const TOKENS = readFileSync(join(__dirname, '..', '..', 'shared', 'tokens.css'), 'utf8')

function token(name: string): string {
  const m = TOKENS.match(new RegExp(`--${name}:\\s*([^;]+);`))
  expect(m, `--${name} is not declared in tokens.css`).not.toBeNull()
  return m![1].trim()
}

function distance(a: string, b: string): number {
  const [r, g, bl] = hexSrgb(a)
  const [r2, g2, b2] = hexSrgb(b)
  return 255 * Math.hypot(r - r2, g - g2, bl - b2)
}

function luminance(hex: string): number {
  const linear = hexSrgb(hex).map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

function contrastRatio(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

describe('selection colour roles', () => {
  it('is orange with nothing open, pink in a feature edit and violet in a sketch', () => {
    expect(selectionColor('none')).toBe(COLOR_SELECTED)
    expect(selectionColor('feature')).toBe(COLOR_SELECTED_EDITING)
    expect(selectionColor('sketch')).toBe(COLOR_SELECTED_SKETCH)
  })

  it('draws a sketch selection in the preview violet, by one constant', () => {
    // The user's ask: a selected sketch line is the same violet as the preview
    // outline, so the sketch reads as one family and the token stays one value.
    expect(COLOR_SELECTED_SKETCH).toBe(COLOR_PREVIEW_EDGE)
  })

  it('keeps the anchor hover accent apart from selection and mate reference B', () => {
    expect(COLOR_ANCHOR_HOVER_ACCENT).not.toBe(COLOR_SELECTED)
    expect(COLOR_ANCHOR_HOVER_ACCENT).not.toBe(COLOR_MATE_REF_B)
  })

  it('mirrors the tokens the panels draw the same roles with', () => {
    // The pick pink is the chip's light pink, so the viewport and the chip
    // read as one thing; the rest are the study's viewport roles.
    expect(COLOR_SELECTED_EDITING.toLowerCase()).toBe(token('mutation-light'))
    expect(COLOR_SELECTED.toLowerCase()).toBe(token('pick'))
    expect(COLOR_PART_EDGE_SEL.toLowerCase()).toBe(token('pick-edge'))
    expect(COLOR_HINT.toLowerCase()).toBe(token('pick-related'))
    expect(COLOR_PREVIEW_EDGE.toLowerCase()).toBe(token('preview-edge'))
  })

  it('keeps the orange pick apart from the preview violet', () => {
    // The pink-to-violet pair is deliberately NOT pinned: they are the same
    // role in two contexts (a feature edit's chips vs a sketch's selection),
    // and only one edit is open at a time, so they never share a scene. The
    // orange and the violet are two strong marks that can pass within a frame
    // of a transition, so they stay apart.
    expect(distance(COLOR_PREVIEW_EDGE, COLOR_SELECTED)).toBeGreaterThanOrEqual(REMOVED_COLOR_MIN_DISTANCE)
  })

  it('keeps the relation hint apart from the violet it now shares a sketch with', () => {
    // Inside a sketch the hint cyan and a selected violet line sit in the same
    // scene; the hint must stay the weaker, separate state it was designed as.
    expect(distance(COLOR_HINT, COLOR_SELECTED_SKETCH)).toBeGreaterThanOrEqual(HINT_COLOR_MIN_DISTANCE)
  })

  it('draws the removal mark in the preview hue, by one constant', () => {
    expect(COLOR_PART_REMOVED).toBe(COLOR_PREVIEW_EDGE)
  })

  it('draws the constraint hover in the mutation token the tile fill wears', () => {
    // The tile's hover fill is var(--mutation); the geometry it reveals is
    // COLOR_CONSTRAINT_HOVER. Pinning the two equal means a token change cannot
    // leave the canvas behind, and the canvas does not mint a second pink.
    expect(COLOR_CONSTRAINT_HOVER.toLowerCase()).toBe(token('mutation'))
  })

  it('draws mate reference B in its violet-blue token, apart from every scene rival', () => {
    // Reference A keeps the edit pink; B must read as the other slot on its
    // chip, entity and orb, so it mirrors --mate-ref-b and stays clear of every
    // colour it can share the assembly with.
    expect(COLOR_MATE_REF_B.toLowerCase()).toBe(token('mate-ref-b'))
    const rivals = [
      COLOR_SELECTED_EDITING, COLOR_HINT, COLOR_SELECTED, COLOR_HOVER, COLOR_ERROR,
      ...PART_COLOR_PALETTE,
    ]
    for (const rival of rivals) {
      expect(distance(COLOR_MATE_REF_B, rival), `against ${rival}`)
        .toBeGreaterThanOrEqual(HINT_COLOR_MIN_DISTANCE)
    }
  })

  it('keeps the mate reference B chip label readable on its fill', () => {
    // The B chip swaps its pink fill for the violet-blue but keeps the shared
    // white label (--on-mutation); 4.5:1 is the small-text floor.
    expect(contrastRatio(token('mate-ref-b'), token('on-mutation'))).toBeGreaterThanOrEqual(4.5)
  })
})

describe('the edit switch', () => {
  beforeEach(() => {
    useEditorState.setState({ editingFeatureId: null, activeSketchFeatureId: null })
    useAssemblyStore.setState({ editingSubject: { kind: 'none' } })
  })

  it('follows the part editor: violet in an open sketch, pink in a feature edit, orange outside', () => {
    const { result } = renderHook(() => usePartSelectionColor())
    expect(result.current).toBe(COLOR_SELECTED)
    act(() => { useEditorState.setState({ editingFeatureId: 'ex1' }) })
    expect(result.current).toBe(COLOR_SELECTED_EDITING)
    act(() => { useEditorState.setState({ editingFeatureId: 'sk1', activeSketchFeatureId: 'sk1' }) })
    expect(result.current).toBe(COLOR_SELECTED_SKETCH)
    // Closing the sketch flips it back on the same fact the page clears.
    act(() => { useEditorState.setState({ editingFeatureId: null, activeSketchFeatureId: null }) })
    expect(result.current).toBe(COLOR_SELECTED)
  })

  it('keeps the orange with no edit open even if a sketch id is left behind', () => {
    // The open edit gates the two edit hues; a stale derived sketch id alone
    // must not violet a part-view selection.
    const { result } = renderHook(() => usePartSelectionColor())
    act(() => { useEditorState.setState({ editingFeatureId: null, activeSketchFeatureId: 'sk1' }) })
    expect(result.current).toBe(COLOR_SELECTED)
  })

  it('follows the assembly editor: pink while an instance or mate editor is open', () => {
    // Assemblies have no sketch, so the twin only ever asks for feature/none.
    const { result } = renderHook(() => useAssemblySelectionColor())
    expect(result.current).toBe(COLOR_SELECTED)
    act(() => { useAssemblyStore.setState({ editingSubject: { kind: 'mate', id: 'm1' } }) })
    expect(result.current).toBe(COLOR_SELECTED_EDITING)
    act(() => { useAssemblyStore.setState({ editingSubject: { kind: 'instance', handle: 'a' } }) })
    expect(result.current).toBe(COLOR_SELECTED_EDITING)
    act(() => { useAssemblyStore.setState({ editingSubject: { kind: 'none' } }) })
    expect(result.current).toBe(COLOR_SELECTED)
  })
})

describe('selection marks reach the screen as authored', () => {
  const MARKS = [COLOR_SELECTED, COLOR_SELECTED_EDITING, COLOR_MATE_REF_B, COLOR_SELECTED_SKETCH]
  const close = (a: Rgb, b: Rgb) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6))

  it('inverts the output transform exactly, at any exposure', () => {
    for (const hex of MARKS) {
      for (const exposure of [0.5, 1, 1.6]) {
        close(outputSrgb(linearForOutput(hexSrgb(hex), exposure), exposure), hexSrgb(hex))
      }
    }
  })

  it('hands the mark the inverted colour, not the hex the tone mapping would shift', () => {
    for (const hex of MARKS) {
      const mark = markColor(hex)
      close(outputSrgb([mark.r, mark.g, mark.b]), hexSrgb(hex))
    }
  })

  it('follows the Brightness row, which scales the mark like every tone-mapped input', () => {
    useViewOptionsStore.setState({ brightness: 1 })
    const { result } = renderHook(() => useMarkColor(COLOR_SELECTED_EDITING))
    expect(result.current).toEqual(markColor(COLOR_SELECTED_EDITING, 1))
    act(() => { useViewOptionsStore.setState({ brightness: 1.6 }) })
    expect(result.current).toEqual(markColor(COLOR_SELECTED_EDITING, 1.6))
    useViewOptionsStore.setState({ brightness: 1 })
  })

  it('would shift visibly if it were tone mapped as an ordinary colour', () => {
    // The reason the marks exist: ACES carries the pick pink #ff8fd0 to about
    // #eaa7d0, a paler, greyer pink than the chip it should match.
    const ordinary = new THREE.Color(COLOR_SELECTED_EDITING)
    const shown = outputSrgb([ordinary.r, ordinary.g, ordinary.b])
    const [r, g, b] = hexSrgb(COLOR_SELECTED_EDITING)
    expect(255 * Math.hypot(shown[0] - r, shown[1] - g, shown[2] - b)).toBeGreaterThan(20)
  })
})
