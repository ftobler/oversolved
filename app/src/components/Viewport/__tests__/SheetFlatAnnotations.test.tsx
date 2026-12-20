// The flat view's overlay on both skins: each bend line and form marker is
// drawn in the A plane and one thickness along -A, depth tested, with zone
// lines solid white, centre lines dash-dot, and no annotation colour from the
// selection or hover palette. Up and down bends look identical; their direction
// stays in the payload for the bend table and DXF.

import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import {
  COLOR_HINT, COLOR_HINT_FAILED, COLOR_HOVER, COLOR_MATE_REF_B, COLOR_PART_EDGE,
  COLOR_PART_EDGE_SEL, COLOR_PART_REMOVED, COLOR_PART_SELECTED, COLOR_PREVIEW,
  COLOR_PREVIEW_EDGE, COLOR_PROJECTED, COLOR_SELECTED, COLOR_SELECTED_EDITING,
  COLOR_SELECTED_SKETCH, COLOR_CONSTRAINT_HOVER,
} from '@/utils/core/partColors'
import type { FlatMeshPayload } from '@/kernel/sheet/flatMesh'
import type { PartRenderItem } from '@/utils/partRender'
import {
  FLAT_ANNOTATION_COLORS, dashDotPattern, patternedSegments,
} from '@/components/Viewport/sheetAnnotations'

const captured = vi.hoisted(() => ({ lines: [] as Record<string, unknown>[] }))
vi.mock('@react-three/fiber', () => ({
  useThree: () => ({ camera: { isOrthographicCamera: true, zoom: 1 } }),
}))
vi.mock('@react-three/drei', () => ({
  Line: (props: Record<string, unknown>) => {
    captured.lines.push(props)
    return null
  },
}))

import { SheetFlatAnnotations } from '@/components/Viewport/SheetFlatAnnotations'

function flatPayload(over: Partial<FlatMeshPayload> = {}): FlatMeshPayload {
  return {
    positions: new Float32Array(9),
    normals: new Float32Array(9),
    indices: new Uint32Array([0, 1, 2]),
    triangle_to_face: Int32Array.from([0]),
    edges: [],
    edge_to_index: Int32Array.from([]),
    bendLines: [],
    formMarkers: [],
    thickness: 2,
    normal: [0, 0, 1],
    ...over,
  }
}

function item(flat: FlatMeshPayload): PartRenderItem {
  return {
    key: 'body1',
    featureId: 'ex1',
    partId: 'body1',
    mesh: {
      vertices: new Float32Array([0, 0, 0]),
      faces: new Uint32Array([0, 0, 0]),
      face_data: [],
      face_queries: [],
    },
    edges: [],
    visible: true,
    flat,
  }
}

type Point = [number, number, number]

function pointsOf(props: Record<string, unknown>): Point[] {
  return props.points as Point[]
}

beforeEach(() => {
  captured.lines.length = 0
})

describe('SheetFlatAnnotations', () => {
  it('draws a zone line twice, once per skin, depth tested and solid white', () => {
    render(<SheetFlatAnnotations items={[item(flatPayload({
      bendLines: [{
        bend: 0, kind: 'zone_start', direction: 'up', a: [0, 0, 0], b: [10, 0, 0],
      }],
    }))]} />)
    expect(captured.lines).toHaveLength(2)
    const byDepth = new Map<number, Point[]>()
    for (const line of captured.lines) {
      expect(line.depthTest).toBe(true)
      expect(line.lineWidth).toBe(1)
      expect(line.color).toBe(COLOR_PART_EDGE)
      const points = pointsOf(line)
      // A solid zone line is one segment, not a dash pattern.
      expect(points).toHaveLength(2)
      expect(points[0][2]).toBeCloseTo(points[1][2])
      byDepth.set(points[0][2], points)
    }
    expect(byDepth.get(0)).toEqual([[0, 0, 0], [10, 0, 0]])
    expect(byDepth.get(-2)).toEqual([[0, 0, -2], [10, 0, -2]])
  })

  it('keeps the centre line dash-dot pattern and colour on both skins', () => {
    render(<SheetFlatAnnotations items={[item(flatPayload({
      bendLines: [{
        bend: 0, kind: 'centre', direction: 'up', a: [0, 0, 0], b: [30, 0, 0],
      }],
    }))]} />)
    expect(captured.lines).toHaveLength(2)
    const expected = patternedSegments([0, 0, 0], [30, 0, 0], dashDotPattern(10, 4, 1.5))
    for (const line of captured.lines) {
      expect(line.depthTest).toBe(true)
      expect(line.color).toBe(COLOR_PREVIEW)
      expect(line.lineWidth).toBe(1)
      const points = pointsOf(line)
      expect(points).toHaveLength(expected.length * 2)
      const z = points[0][2]
      expect(points[0][0]).toBeCloseTo(0)
      expect(points[0][1]).toBeCloseTo(0)
      expect(points[points.length - 1][0]).toBeCloseTo(expected[expected.length - 1][1][0])
      expect(points[points.length - 1][1]).toBeCloseTo(0)
      expect(z === 0 || Math.abs(z + 2) < 1e-9).toBe(true)
    }
  })

  it('draws form markers on both skins as well', () => {
    render(<SheetFlatAnnotations items={[item(flatPayload({
      formMarkers: [{
        form: 0,
        outline: [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0], [0, 0, 0]],
        centre: [2, 2, 0],
        xAxis: [1, 0, 0],
        yAxis: [0, 1, 0],
      }],
    }))]} />)
    // One outline and one cross per skin.
    expect(captured.lines).toHaveLength(4)
    const outlineDepths = new Set<number>()
    for (const line of captured.lines) {
      expect(line.depthTest).toBe(true)
      expect(line.color).toBe(COLOR_PROJECTED)
      expect(line.lineWidth).toBe(1)
      const points = pointsOf(line)
      if (points.length === 5) outlineDepths.add(points[0][2])
    }
    expect([...outlineDepths].sort()).toEqual([-2, 0])
  })

  it('renders an up and a down bend identically while the payload keeps the direction', () => {
    const renderBend = (direction: 'up' | 'down'): Record<string, unknown>[] => {
      captured.lines.length = 0
      const flat = flatPayload({
        bendLines: [{
          bend: 0, kind: 'zone_end', direction, a: [0, 0, 0], b: [0, 10, 0],
        }],
      })
      expect(flat.bendLines[0].direction).toBe(direction)
      render(<SheetFlatAnnotations items={[item(flat)]} />)
      return captured.lines.map((line) => ({
        points: pointsOf(line),
        color: line.color,
        lineWidth: line.lineWidth,
        depthTest: line.depthTest,
      }))
    }
    expect(renderBend('up')).toEqual(renderBend('down'))
  })

  it('uses no selection or hover colour anywhere in the overlay palette', () => {
    const forbidden = new Set([
      COLOR_HOVER, COLOR_SELECTED, COLOR_SELECTED_EDITING, COLOR_SELECTED_SKETCH,
      COLOR_PART_SELECTED, COLOR_PART_EDGE_SEL, COLOR_HINT, COLOR_HINT_FAILED,
      COLOR_CONSTRAINT_HOVER, COLOR_MATE_REF_B, COLOR_PREVIEW_EDGE, COLOR_PART_REMOVED,
    ])
    const palette = Object.values(FLAT_ANNOTATION_COLORS)
    for (const color of palette) expect(forbidden.has(color)).toBe(false)
    expect(new Set(palette)).toEqual(new Set([COLOR_PART_EDGE, COLOR_PREVIEW, COLOR_PROJECTED]))
  })
})
