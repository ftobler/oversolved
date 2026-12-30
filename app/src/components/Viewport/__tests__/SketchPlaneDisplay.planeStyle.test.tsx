import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { SketchPlaneDisplay } from '@/components/Viewport/SketchPlaneDisplay'

const seams = vi.hoisted(() => ({
  surfaceProps: vi.fn(),
}))

vi.mock('@/components/Viewport/PlaneVisual', () => ({
  PlaneSurface: (props: Record<string, unknown>) => { seams.surfaceProps(props); return null },
  PlaneLabel: () => null,
}))

const SQUARE = { minX: -50, maxX: 50, minY: -50, maxY: 50 }

describe('SketchPlaneDisplay plane style', () => {
  it('asks PlaneSurface for the sketch style', () => {
    seams.surfaceProps.mockClear()
    render(<SketchPlaneDisplay planeQuery="@builtin_plane_front" rect={SQUARE} />)
    expect(seams.surfaceProps).toHaveBeenCalledWith(expect.objectContaining({ state: 'sketch' }))
  })
})
