// The triad draws through the part it sits inside, so it must draw AFTER the
// body. three's opaque pass sorts by renderOrder and only breaks a tie on
// material.id (r183 painterSortStable), so at the default order the winner is
// whichever material was created last. That is not stated order: a body
// remounted after the triad (Hide/Show, a shading toggle, a section, an
// analysis mode) mints a newer material and paints over the triad, and when its
// id lands between the triad's materials only part of the triad survives.
//
// A see-through part draws in a later pass than every opaque object, whatever
// their render orders, so the triad has to be in the last pass itself.
//
// This test takes the render orders the triad actually draws with, builds the
// same objects, and sorts them with three's own WebGLRenderList. It fails for
// the "body material is newer" creation order before the fix.
import { describe, it, expect, vi } from 'vitest'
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
import { GIZMO_AXES } from '@/utils/gizmoPickGeometry'
import type { GizmoDragState } from '@/types/drag'
import { partSurfaceLook } from '@/components/Geometry3D/constants'
import { assemblyPartMaterialProps } from '@/components/Geometry3D/partMaterial'

interface PieceOrder {
  renderOrder: number
  transparent: boolean
  // A line uses drei's LineMaterial in the app; a mesh a basic material.
  line: boolean
}

// Idle draws every handle; a drag draws only the held one, plus pieces no other
// state has: the ring's dial and the plane's halo.
const AXIS = GIZMO_AXES[0].name
const TRIAD_STATES: Record<string, GizmoDragState | null> = {
  idle: null,
  'axis drag': { kind: 'axis', axis: AXIS },
  'plane drag': { kind: 'plane', axis: AXIS },
  'ring drag': { kind: 'ring', axis: AXIS, datum: 0, swing: Math.PI / 6, snapped: true, snapArmed: true },
}

/** The orders the triad draws its pieces with in one state, straight from the render. */
function collectOrders(drag: GizmoDragState | null): PieceOrder[] {
  lineProps.length = 0
  const { container } = render(
    <TriadGizmo origin={[0, 0, 0]} orientation={[0, 0, 0, 1]} hovered={null} drag={drag} />,
  )

  const orders: PieceOrder[] = lineProps.map(props => ({
    renderOrder: (props.renderOrder as number | undefined) ?? 0,
    transparent: props.transparent === true,
    line: true,
  }))
  for (const mesh of container.querySelectorAll('mesh')) {
    const material = mesh.querySelector('meshbasicmaterial')
    // React drops a bare boolean attribute on an unknown element, so read the
    // props it keeps on the element instead.
    const propsKey = Object.keys(material!).find(key => key.startsWith('__reactProps$'))!
    const props = (material as unknown as Record<string, { transparent?: boolean }>)[propsKey]
    orders.push({
      renderOrder: Number(mesh.getAttribute('renderorder') ?? 0),
      transparent: props.transparent === true,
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

/** A body as the assembly draws it: solid, see-through or glass. */
type PartKind = 'opaque' | 'transparent' | 'glass'

function buildPartMaterial(kind: PartKind): THREE.Material {
  const look = { opaque: {}, transparent: { transparency: 0.5 }, glass: { transmission: 1 } }[kind]
  return new THREE.MeshPhysicalMaterial(assemblyPartMaterialProps(partSurfaceLook(look)))
}

/**
 * The frame's draw order of one body plus the triad's pieces, with the body's
 * material created either before or after the triad's. The latter is what a body
 * remount leaves behind when the triad was already on screen.
 */
function drawOrder(orders: PieceOrder[], kind: PartKind, partMaterialLast: boolean) {
  const olderPartMaterial = partMaterialLast ? null : buildPartMaterial(kind)
  const pieces = orders.map(buildPiece)
  const partMaterial = olderPartMaterial ?? buildPartMaterial(kind)
  const firstTriadId = Math.min(...pieces.map(p => materialId(p.material)))
  // Precondition: the tie-break follows the creation order this scenario means
  // to model, so the assertion below is about the sort, not about the clock.
  expect(materialId(partMaterial) > firstTriadId).toBe(partMaterialLast)

  const part = new THREE.Mesh(new THREE.BoxGeometry(), partMaterial)
  part.renderOrder = 0
  const list = renderList()
  // The body is nearer than the triad inside it, which is the losing side of
  // the back-to-front sort.
  list.push(part, part.geometry, partMaterial, 0, 5, null)
  for (const piece of pieces) {
    list.push(piece.object, piece.geometry, piece.material, 0, 10, null)
  }
  list.sort(undefined as never, undefined as never)
  // three draws the three passes in this order whatever a renderOrder says.
  const order = [...list.opaque, ...list.transmissive, ...list.transparent].map(item => item.object)
  return { order, part, pieces }
}

describe.each(Object.entries(TRIAD_STATES))('triad draw order against the part: %s', (_state, drag) => {
  const orders = collectOrders(drag)

  it('puts every piece in the last pass', () => {
    expect(orders.length).toBeGreaterThan(0)
    expect(orders.filter(order => !order.transparent)).toEqual([])
  })

  it.each([
    ['opaque', false], ['opaque', true],
    ['transparent', false], ['transparent', true],
    ['glass', false], ['glass', true],
  ] as [PartKind, boolean][])('draws every piece after a %s part (part material newer: %s)', (kind, newer) => {
    const { order, part, pieces } = drawOrder(orders, kind, newer)
    for (const piece of pieces) {
      expect(order.indexOf(piece.object)).toBeGreaterThan(order.indexOf(part))
    }
  })
})
