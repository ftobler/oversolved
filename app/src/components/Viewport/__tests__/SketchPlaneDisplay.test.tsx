import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'
import { SketchPlaneDisplay } from '@/components/Viewport/SketchPlaneDisplay'

const MockText = vi.fn(({ children }: { children: string }) => (
  <div data-testid="sketch-label">{children}</div>
))

vi.mock('@react-three/drei', () => ({
  Line: () => null,
  Text: (props: { children: string }) => {
    MockText(props)
    return null
  },
}))

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

const SQUARE = { minX: -50, maxX: 50, minY: -50, maxY: 50 }

describe('SketchPlaneDisplay', () => {
  beforeEach(() => {
    MockText.mockClear()
  })

  it('renders label when sketchLabel is provided', () => {
    render(
      <SketchPlaneDisplay
        planeQuery="@builtin_plane_front"
        rect={SQUARE}
        sketchLabel="Sketch 1"
      />
    )

    expect(MockText).toHaveBeenCalled()
    const textCall = MockText.mock.calls[0][0]
    expect(textCall.children).toBe('Sketch 1')
  })

  it('renders without label when sketchLabel is not provided', () => {
    render(
      <SketchPlaneDisplay
        planeQuery="@builtin_plane_front"
        rect={SQUARE}
      />
    )

    expect(MockText).not.toHaveBeenCalled()
  })

  it('returns null for non-builtin planes', () => {
    const { container } = render(
      <SketchPlaneDisplay
        planeQuery="@feature_123"
        rect={SQUARE}
        sketchLabel="Custom"
      />
    )

    expect(container.innerHTML).toBe('')
  })

  it('renders the top builtin plane with its -90deg X rotation', () => {
    const { container } = render(
      <SketchPlaneDisplay planeQuery="@builtin_plane_top" rect={SQUARE} />
    )
    const group = container.querySelector('group')
    expect(group).not.toBeNull()
    expect(group!.getAttribute('rotation')).toContain(String(-Math.PI / 2))
  })

  it('renders the right builtin plane with its 90deg Y rotation', () => {
    const { container } = render(
      <SketchPlaneDisplay planeQuery="@builtin_plane_right" rect={SQUARE} />
    )
    const group = container.querySelector('group')
    expect(group).not.toBeNull()
    expect(group!.getAttribute('rotation')).toContain(String(Math.PI / 2))
  })

  it('returns null for a query without an @ selector', () => {
    const { container } = render(
      <SketchPlaneDisplay planeQuery="builtin_plane_top" rect={SQUARE} />
    )
    expect(container.innerHTML).toBe('')
  })

  it('sizes and centres the surface on the rect and hangs the label off its top-left', () => {
    const { container } = render(
      <SketchPlaneDisplay
        planeQuery="@builtin_plane_front"
        rect={{ minX: -50, maxX: 220, minY: -60, maxY: 50 }}
        sketchLabel="Sketch 1"
      />
    )
    // jsdom renders the R3F intrinsics as plain elements with stringified props.
    expect(container.querySelector('planegeometry')!.getAttribute('args')).toBe('270,110')
    const groups = container.querySelectorAll('group')
    expect(groups[1].getAttribute('position')).toBe('85,-5,0')
    // PlaneLabel nudges its anchor by (+1, +0.03) off the corner it is given.
    expect(groups[2].getAttribute('position')).toBe('-49,50.03,0.001')
  })
})
