// @vitest-environment jsdom
//
// The viewport selection hue (RECONCILE, 2026-12-05): a pick is pink while an
// edit is open, since it feeds that edit and becomes one of its chips, and
// orange outside edits; the preview violet stays apart from both; selection
// marks reach the screen as their token, past the output tone mapping. All of
// it is pinned here on constants, pure functions and the two store hooks, so
// none of it needs a canvas.
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, renderHook } from '@testing-library/react'
import * as THREE from 'three'
import {
  COLOR_HINT, COLOR_PART_EDGE_SEL, COLOR_PART_REMOVED, COLOR_PREVIEW_EDGE,
  COLOR_SELECTED, COLOR_SELECTED_EDITING, REMOVED_COLOR_MIN_DISTANCE, selectionColor,
} from '@/components/Geometry3D/constants'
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

describe('selection colour roles', () => {
  it('is pink while an edit is open and orange outside', () => {
    expect(selectionColor(true)).toBe(COLOR_SELECTED_EDITING)
    expect(selectionColor(false)).toBe(COLOR_SELECTED)
  })

  it('mirrors the tokens the panels draw the same roles with', () => {
    // The pick pink is the chip's light pink, so the viewport and the chip
    // read as one thing; the rest are the study's viewport roles.
    expect(COLOR_SELECTED_EDITING.toLowerCase()).toBe(token('mutation-light'))
    expect(COLOR_SELECTED.toLowerCase()).toBe(token('pick'))
    expect(COLOR_PART_EDGE_SEL.toLowerCase()).toBe(token('pick-edge'))
    expect(COLOR_HINT.toLowerCase()).toBe(token('pick-related'))
  })

  it('keeps the preview violet apart from both selection hues', () => {
    expect(distance(COLOR_PREVIEW_EDGE, COLOR_SELECTED_EDITING)).toBeGreaterThanOrEqual(REMOVED_COLOR_MIN_DISTANCE)
    expect(distance(COLOR_PREVIEW_EDGE, COLOR_SELECTED)).toBeGreaterThanOrEqual(REMOVED_COLOR_MIN_DISTANCE)
  })

  it('draws the removal mark in the preview hue, by one constant', () => {
    expect(COLOR_PART_REMOVED).toBe(COLOR_PREVIEW_EDGE)
  })
})

describe('the edit switch', () => {
  beforeEach(() => {
    useEditorState.setState({ editingFeatureId: null })
    useAssemblyStore.setState({ editingSubject: { kind: 'none' } })
  })

  it('follows the part editor: pink exactly while a feature or sketch edit is open', () => {
    const { result } = renderHook(() => usePartSelectionColor())
    expect(result.current).toBe(COLOR_SELECTED)
    act(() => { useEditorState.setState({ editingFeatureId: 'sk1' }) })
    expect(result.current).toBe(COLOR_SELECTED_EDITING)
    act(() => { useEditorState.setState({ editingFeatureId: null }) })
    expect(result.current).toBe(COLOR_SELECTED)
  })

  it('follows the assembly editor: pink while an instance or mate editor is open', () => {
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
  const MARKS = [COLOR_SELECTED, COLOR_SELECTED_EDITING, COLOR_PREVIEW_EDGE]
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
