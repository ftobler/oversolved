// The triad draws through the part it sits inside, so it must draw AFTER the
// body. three's opaque pass sorts by renderOrder and only breaks a tie on
// material.id (r183 painterSortStable), so at the default order the winner is
// whichever material was created last. That is not stated order: a body
// remounted after the triad (Hide/Show, a shading toggle, a section, an
// analysis mode) mints a newer material and paints over the triad, and when its
// id lands between the triad's materials only part of the triad survives.
//
// This test takes the render orders the triad actually draws with, builds the
// same objects, and sorts them with three's own WebGLRenderList. It fails for
// the "body material is newer" creation order before the fix.
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { render } from '@testing-library/react'
import type { ReactNode } from 'react'
import * as THREE from 'three'
import { LineMaterial } from 'three-stdlib'
import { WebGLRenderList } from 'three/src/renderers/webgl/WebGLRenderLists.js'

// drei's <Line> is a Line2 primitive and <Text> pulls in troika; neither
// survives jsdom. The recorded props are where the triad states its layer.
const lineProps: Record<string, unknown>[] = []

vi.mock('@react-three/drei', () => ({
  Line: (props: Record<string, unknown>) => { lineProps.push(props); return null },
  Billboard: ({ children }: { children?: ReactNode }) => <>{children}</>,
  Text: () => null,
}))

vi.mock('@react-three/fiber', () => ({
  useFrame: vi.fn(),
  useThree: () => ({ camera: {} }),
}))

vi.mock('@/components/Viewport/labelFont', () => ({
  LABEL_FONT: '/fonts/stub.woff',
  LABEL_CHARACTERS: undefined,
}))

import TriadGizmo from '@/components/Viewport/assembly/TriadGizmo'

interface PieceOrder {
  renderOrder: number
  transparent: boolean
  // A line uses drei's LineMaterial in the app; a mesh a basic material.
  line: boolean
}

/** The orders the idle triad draws its pieces with, straight from the render. */
function collectOrders(): PieceOrder[] {
  lineProps.length = 0
  const { container } = render(
    <TriadGizmo origin={[0, 0, 0]} orientation={[0, 0, 0, 1]} hovered={null} drag={null} />,
  )

  const orders: PieceOrder[] = lineProps.map(props => ({
    renderOrder: (props.renderOrder as number | undefined) ?? 0,
    transparent: props.transparent === true,
    line: true,
  }))
  for (const mesh of container.querySelectorAll('mesh')) {
    const material = mesh.querySelector('meshbasicmaterial')
    // React drops a bare boolean attribute on an unknown element, so the plane
    // quads are told apart by the opacity only they carry.
    orders.push({
      renderOrder: Number(mesh.getAttribute('renderorder') ?? 0),
      transparent: material?.hasAttribute('opacity') ?? false,
      line: false,
    })
  }
  return orders
}

// three's runtime constructor takes no arguments; DefinitelyTyped still
// declares the properties registry it stopped reading.
function renderList() {
  return new WebGLRenderList(undefined as never)
}

// Material.id comes from a creation counter at runtime; @types/three no longer
// declares it, but the sort tie-break is exactly what this test is about.
function materialId(material: THREE.Material): number {
  return (material as unknown as { id: number }).id
}

interface Piece {
  object: THREE.Object3D
  material: THREE.Material
  geometry: THREE.BufferGeometry
  transparent: boolean
}

function buildPiece(order: PieceOrder): Piece {
  const material = order.line
    ? new LineMaterial({ color: 0xffffff, transparent: order.transparent })
    : new THREE.MeshBasicMaterial({ transparent: order.transparent })
  const geometry = new THREE.BufferGeometry()
  const object = order.line ? new THREE.Line(geometry, material) : new THREE.Mesh(geometry, material)
  object.renderOrder = order.renderOrder
  return { object, material, geometry, transparent: order.transparent }
}

/**
 * Sort one body plus the triad's drawn pieces, with the body's material created
 * either before or after the triad's. The latter is what a body remount leaves
 * behind when the triad was already on screen.
 */
function sortedOpaque(orders: PieceOrder[], partMaterialLast: boolean) {
  const olderPartMaterial = partMaterialLast ? null : new THREE.MeshStandardMaterial()
  const pieces = orders.map(buildPiece)
  const partMaterial = olderPartMaterial ?? new THREE.MeshStandardMaterial()
  const firstTriadId = Math.min(...pieces.map(p => materialId(p.material)))
  // Precondition: the tie-break follows the creation order this scenario means
  // to model, so the assertion below is about the sort, not about the clock.
  expect(materialId(partMaterial) > firstTriadId).toBe(partMaterialLast)

  const part = new THREE.Mesh(new THREE.BoxGeometry(), partMaterial)
  part.renderOrder = 0
  const list = renderList()
  list.push(part, part.geometry, partMaterial, 0, 10, null)
  for (const piece of pieces) {
    list.push(piece.object, piece.geometry, piece.material, 0, 5, null)
  }
  list.sort(undefined as never, undefined as never)
  return { order: list.opaque.map(item => item.object), part, pieces }
}

describe('triad draw order against the part', () => {
  let orders: PieceOrder[] = []

  beforeAll(() => { orders = collectOrders() })

  it('draws every opaque triad piece after a part whose material is older', () => {
    const { order, part, pieces } = sortedOpaque(orders, false)
    for (const piece of pieces.filter(p => !p.transparent)) {
      expect(order.indexOf(piece.object)).toBeGreaterThan(order.indexOf(part))
    }
  })

  it('draws every opaque triad piece after a part remounted with a newer material', () => {
    const { order, part, pieces } = sortedOpaque(orders, true)
    // Before the fix the triad sits at the default order too, so the newer body
    // material sorts after it and paints the triad out.
    for (const piece of pieces.filter(p => !p.transparent)) {
      expect(order.indexOf(piece.object)).toBeGreaterThan(order.indexOf(part))
    }
  })

  it('keeps the plane quads in the transparent pass, which draws after the part', () => {
    const { order, pieces } = sortedOpaque(orders, true)
    const transparent = pieces.filter(p => p.transparent)
    expect(transparent.length).toBeGreaterThan(0)
    // They are not in the opaque sort at all, so they cannot lose to the body.
    for (const piece of transparent) expect(order).not.toContain(piece.object)
  })
})
