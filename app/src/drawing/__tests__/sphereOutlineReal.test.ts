// @vitest-environment node
//
// The slotted sphere and plain cylinder outline check on the real kernel. A
// revolve seam that falls on the sphere silhouette arrives from HLR as a
// visible sharp edge; the projection used to drop it as a display-only seam,
// which removed the lower half of the sphere outline in the front view. The
// rendered visible outline is measured against the analytic silhouette, and the
// view must raise no lost-line status or note.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { stringify as stringifyYaml } from 'yaml'
import { sha256Hex } from '@/kernel/sha256'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { installDrawingWasm } from '../engine'
import { newDrawingSession } from '../session'
import { createProjectionHost, type ProjectionJob } from '../projectionHost'
import { OCC_PIN_TAG } from '../occPin'
import { resetProjectionCacheConnection } from '../projectionCache'
import { projectViews } from '@/kernel/drawing/projectViews'
import type { Vec3 } from '@/kernel/drawing/types'
import {
  FRAMES,
  circleSketch,
  extrude,
  installProjectionKernel,
  oc,
  solveBytes,
} from '@/kernel/drawing/__tests__/projectTestUtils'
import type { EntryMeta, WorkspaceEntry } from '@/workspace/types'

const docWasm = loadDocWasmNode()

const VIEWS = ['front', 'top', 'right', 'iso'] as const
type ViewName = (typeof VIEWS)[number]

const SPHERE_RADIUS = 50
const SLOT_HALF = 20
const SLOT_BOTTOM = 20
const CYLINDER_RADIUS = 50
const CYLINDER_HEIGHT = 100

function slottedSphereSpec(): Record<string, unknown> {
  const r = SPHERE_RADIUS
  const half = SLOT_HALF
  const bottom = SLOT_BOTTOM
  const top = r * 1.2
  return {
    features: [
      {
        id: 'profile',
        kind: 'sketch',
        label: 'Half circle',
        plane: '@builtin_plane_front',
        entities: [{ id: 'arc', kind: 'arc' }, { id: 'chord', kind: 'line' }],
        initial: { arc: [0, 0, r, 0, 180], chord: [-r, 0, r, 0] },
        constraints: [
          { id: 'c1', kind: 'coincident', a: { entity: 'arc', point: 'start' }, b: { entity: 'chord', point: 'end' } },
          { id: 'c2', kind: 'coincident', a: { entity: 'arc', point: 'end' }, b: { entity: 'chord', point: 'start' } },
          { id: 'c3', kind: 'horizontal', target: { entity: 'chord' } },
          { id: 'c4', kind: 'radius', target: { entity: 'arc' }, value: r },
          { id: 'c5', kind: 'fixed', target: { entity: 'chord' } },
        ],
      },
      {
        id: 'axis',
        kind: 'sketch',
        label: 'Axis',
        plane: '@builtin_plane_front',
        entities: [{ id: 'ax', kind: 'line', construction: true }],
        initial: { ax: [-r, 0, r, 0] },
        constraints: [{ id: 'f1', kind: 'fixed', target: { entity: 'ax' } }],
      },
      {
        id: 'sphere',
        kind: 'revolve',
        revolve: { sketch: '$profile', angle: 360, axis: '@axis/ax', operation: 'new' },
      },
      {
        id: 'slot',
        kind: 'sketch',
        label: 'Slot',
        plane: '@builtin_plane_front',
        entities: [
          { id: 'bottom', kind: 'line' },
          { id: 'right', kind: 'line' },
          { id: 'top', kind: 'line' },
          { id: 'left', kind: 'line' },
        ],
        initial: {
          bottom: [-half, bottom, half, bottom],
          right: [half, bottom, half, top],
          top: [half, top, -half, top],
          left: [-half, top, -half, bottom],
        },
        constraints: [
          { id: 's1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
          { id: 's2', kind: 'coincident', a: { entity: 'right', point: 'end' }, b: { entity: 'top', point: 'start' } },
          { id: 's3', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
          { id: 's4', kind: 'coincident', a: { entity: 'left', point: 'end' }, b: { entity: 'bottom', point: 'start' } },
          { id: 's5', kind: 'horizontal', target: { entity: 'bottom' } },
          { id: 's6', kind: 'horizontal', target: { entity: 'top' } },
          { id: 's7', kind: 'vertical', target: { entity: 'right' } },
          { id: 's8', kind: 'vertical', target: { entity: 'left' } },
          { id: 's9', kind: 'length', target: { entity: 'bottom' }, value: half * 2 },
          { id: 's10', kind: 'length', target: { entity: 'left' }, value: top - bottom },
          { id: 's11', kind: 'fixed', target: { entity: 'bottom', point: 'start' } },
        ],
      },
      {
        id: 'cut',
        kind: 'extrude',
        extrude: { sketch: '$slot', distance: r * 2.4, direction: 'symmetric', operation: 'cut' },
      },
    ],
  }
}

function cylinderSpec(): Record<string, unknown> {
  return {
    features: [
      circleSketch('base', 0, 0, CYLINDER_RADIUS * 2),
      extrude('base', 'body', CYLINDER_HEIGHT),
    ],
  }
}

class MemoryWorkspace {
  text: string
  entry: EntryMeta

  constructor(text: string, name: string) {
    this.text = text
    this.entry = {
      id: 'part-1',
      path: `documents/${name}.yaml`,
      kind: 'document',
      name,
      docKind: 'part',
      rev: 1,
      contentHash: sha256Hex(text),
    }
  }

  async listEntries(): Promise<EntryMeta[]> {
    return [this.entry]
  }

  async readEntry(): Promise<WorkspaceEntry> {
    return { ...this.entry, text: this.text }
  }

  async resolveFile(): Promise<Uint8Array | undefined> {
    return undefined
  }
}

function cross(a: readonly number[], b: readonly number[]): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

/** The sphere silhouette arc length after the slot removes its share. */
function expectedSphereOutline(view: ViewName): number {
  const frame = FRAMES[view]
  const up = cross([-frame.dir[0], -frame.dir[1], -frame.dir[2]], frame.x_dir)
  const steps = 200_000
  let removed = 0
  for (let i = 0; i < steps; i++) {
    const theta = ((i + 0.5) / steps) * Math.PI * 2
    const c = Math.cos(theta) * SPHERE_RADIUS
    const s = Math.sin(theta) * SPHERE_RADIUS
    const point = [
      c * frame.x_dir[0] + s * up[0],
      c * frame.x_dir[1] + s * up[1],
      c * frame.x_dir[2] + s * up[2],
    ]
    if (Math.abs(point[0]) <= SLOT_HALF && point[1] >= SLOT_BOTTOM) removed++
  }
  return Math.PI * 2 * SPHERE_RADIUS * (1 - removed / steps)
}

function ellipsePerimeter(a: number, b: number): number {
  const steps = 4096
  let total = 0
  for (let i = 0; i < steps; i++) {
    const t = ((i + 0.5) / steps) * Math.PI * 2
    total += Math.hypot(-a * Math.sin(t), b * Math.cos(t))
  }
  return (total / steps) * Math.PI * 2
}

function expectedCylinderOutline(view: ViewName): number {
  const r = CYLINDER_RADIUS
  const h = CYLINDER_HEIGHT
  switch (view) {
    case 'front':
    case 'right':
      return 2 * h + 4 * r
    case 'top':
      return 2 * Math.PI * r
    case 'iso': {
      const ellipse = ellipsePerimeter(r, r / Math.sqrt(3))
      return ellipse * 1.5 + 2 * h * Math.sqrt(2 / 3)
    }
  }
}

interface SvgArc {
  rx: number
  ry: number
  length: number
}

interface SvgPrimitive {
  kind: 'line' | 'circle' | 'path'
  length: number
  radius?: number
  arcs?: SvgArc[]
}

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  const re = /([a-zA-Z0-9_-]+)="([^"]*)"/g
  for (const match of tag.matchAll(re)) out[match[1]] = match[2]
  return out
}

/** Endpoint-to-center SVG arc length, with the exact circle shortcut. */
function svgArcLength(
  x1: number,
  y1: number,
  rx: number,
  ry: number,
  rotationDeg: number,
  largeArc: boolean,
  sweep: boolean,
  x2: number,
  y2: number,
): number {
  if (x1 === x2 && y1 === y2) return 0
  rx = Math.abs(rx)
  ry = Math.abs(ry)
  if (rx === 0 || ry === 0) return Math.hypot(x2 - x1, y2 - y1)
  if (Math.abs(rx - ry) <= 1e-9) {
    const chord = Math.hypot(x2 - x1, y2 - y1)
    const ratio = Math.min(1, chord / (2 * rx))
    const minor = 2 * Math.asin(ratio)
    return rx * (largeArc ? 2 * Math.PI - minor : minor)
  }
  const phi = (rotationDeg * Math.PI) / 180
  const cosPhi = Math.cos(phi)
  const sinPhi = Math.sin(phi)
  const dx = (x1 - x2) / 2
  const dy = (y1 - y2) / 2
  const x1p = cosPhi * dx + sinPhi * dy
  const y1p = -sinPhi * dx + cosPhi * dy
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
  if (lambda > 1) {
    const scale = Math.sqrt(lambda)
    rx *= scale
    ry *= scale
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
  const sign = largeArc === sweep ? -1 : 1
  const coef = sign * Math.sqrt(Math.max(0, num / den))
  const cxp = (coef * rx * y1p) / ry
  const cyp = (-coef * ry * x1p) / rx
  const angle = (ux: number, uy: number, vx: number, vy: number): number => {
    const dot = ux * vx + uy * vy
    const det = ux * vy - uy * vx
    return Math.atan2(det, dot)
  }
  const ux = (x1p - cxp) / rx
  const uy = (y1p - cyp) / ry
  const vx = (-x1p - cxp) / rx
  const vy = (-y1p - cyp) / ry
  const theta1 = angle(1, 0, ux, uy)
  let delta = angle(ux, uy, vx, vy)
  if (!sweep && delta > 0) delta -= Math.PI * 2
  if (sweep && delta < 0) delta += Math.PI * 2
  const steps = 512
  let total = 0
  for (let i = 0; i < steps; i++) {
    const t = theta1 + (delta * (i + 0.5)) / steps
    total += Math.hypot(rx * Math.sin(t), ry * Math.cos(t))
  }
  return Math.abs((total / steps) * delta)
}

function pathArcs(d: string): SvgArc[] {
  const tokens = d.match(/[A-Za-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []
  const arcs: SvgArc[] = []
  let i = 0
  let x = 0
  let y = 0
  while (i < tokens.length) {
    const command = tokens[i++]
    if (command === 'M') {
      x = Number(tokens[i++])
      y = Number(tokens[i++])
      continue
    }
    if (command !== 'A') throw new Error(`unexpected SVG path command ${command}`)
    const rx = Number(tokens[i++])
    const ry = Number(tokens[i++])
    const rotation = Number(tokens[i++])
    const largeArc = Number(tokens[i++]) === 1
    const sweep = Number(tokens[i++]) === 1
    const ex = Number(tokens[i++])
    const ey = Number(tokens[i++])
    arcs.push({ rx, ry, length: svgArcLength(x, y, rx, ry, rotation, largeArc, sweep, ex, ey) })
    x = ex
    y = ey
  }
  return arcs
}

/** Visible stroke primitives in one geometry group's export SVG. */
function visiblePrimitives(svg: string): SvgPrimitive[] {
  const out: SvgPrimitive[] = []
  const tagRe = /<(line|circle|path)\b([^>]*)\/>/g
  for (const match of svg.matchAll(tagRe)) {
    const kind = match[1] as 'line' | 'circle' | 'path'
    const attrs = attributes(match[2])
    // Visible ink is 0.5 mm; hidden and thin are 0.25 mm, hidden dashed.
    if (attrs['stroke-width'] !== '0.5' || attrs['stroke-dasharray'] !== undefined) continue
    if (kind === 'line') {
      out.push({
        kind,
        length: Math.hypot(Number(attrs.x2) - Number(attrs.x1), Number(attrs.y2) - Number(attrs.y1)),
      })
    } else if (kind === 'circle') {
      const radius = Number(attrs.r)
      out.push({ kind, radius, length: 2 * Math.PI * radius })
    } else {
      const arcs = pathArcs(attrs.d)
      out.push({ kind, length: arcs.reduce((sum, arc) => sum + arc.length, 0), arcs })
    }
  }
  return out
}

async function renderViews(spec: Record<string, unknown>, name: string): Promise<Map<ViewName, { svg: string; message: string | undefined }>> {
  const text = stringifyYaml({ kind: 'part', features: spec.features })
  const workspace = new MemoryWorkspace(text, name)
  const opened = newDrawingSession({ seed: 7 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  try {
    const positions: Record<ViewName, [number, number]> = {
      front: [95, 180],
      top: [205, 180],
      right: [315, 180],
      iso: [370, 80],
    }
    for (const view of VIEWS) {
      const result = session.execute({
        type: 'add_base_view',
        id: `v_${view}`,
        sheet: '@s1',
        source: { doc_id: 'part-1', kind: 'part' },
        orientation: { named: view },
        at: positions[view],
      })
      if (!result.ok) throw new Error(result.message)
    }
    const projector = async (job: ProjectionJob) => {
      const files = job.files ? new Map<string, Uint8Array>(Object.entries(job.files)) : undefined
      const reply = await projectViews(job.spec, files, job.frames, job.anchors, job.unitScale)
      return reply === null ? null : {
        projections: reply.projections,
        resolutions: reply.resolutions,
        notes: reply.notes,
      }
    }
    const host = createProjectionHost({ engine: session.handle, workspace, projector, occPinTag: OCC_PIN_TAG })
    await host.refresh()
    expect(host.state().errors.size, JSON.stringify([...host.state().errors])).toBe(0)
    for (const view of VIEWS) {
      const note = host.state().notes.get(`v_${view}`)
      expect(note?.code, `${name}/${view}: no projection note`).not.toBe('lines-dropped')
      expect(note, `${name}/${view}: no projection note`).toBeUndefined()
    }
    const derive = session.handle.derive()
    const groups = session.handle.render('export')
    const svgByKey = new Map(groups.map(group => [group.key, group.svg]))
    const out = new Map<ViewName, { svg: string; message: string | undefined }>()
    for (const view of VIEWS) {
      const row = derive.find(candidate => candidate.id === `v_${view}`)
      expect(row?.status, `${name}/${view}`).toBe('ok')
      const svg = svgByKey.get(`view:v_${view}`)
      if (svg === undefined) throw new Error(`${name}/${view}: no rendered group`)
      out.set(view, { svg, message: row?.message })
    }
    host.dispose()
    return out
  } finally {
    session.dispose()
  }
}

function expectWithin1Percent(measured: number, expected: number, label: string): void {
  expect(expected, label).toBeGreaterThan(0)
  const relative = Math.abs(measured - expected) / expected
  expect(relative, `${label}: drawn ${measured} vs expected ${expected}`).toBeLessThanOrEqual(0.01)
}

describeReal('sphere and cylinder drawing outline (real OCC + doc-wasm)', { deps: { oc, solver: solveBytes, docWasm } }, () => {
  beforeAll(() => {
    installDrawingWasm(docWasm)
    installProjectionKernel()
    globalThis.indexedDB = new IDBFactory()
    resetProjectionCacheConnection()
  })

  it('draws the slotted sphere silhouette complete in every named view', async () => {
    const views = await renderViews(slottedSphereSpec(), 'slotted-sphere')
    for (const view of VIEWS) {
      const { svg, message } = views.get(view)!
      expect(message, `${view}: no render-drop warning`).toBeUndefined()
      const silhouette = visiblePrimitives(svg)
        .filter(primitive => {
          if (primitive.kind === 'circle') return Math.abs((primitive.radius ?? 0) - SPHERE_RADIUS) <= 1e-3
          if (primitive.kind === 'path') {
            return (primitive.arcs ?? []).some(arc =>
              Math.abs(arc.rx - SPHERE_RADIUS) <= 1e-3 && Math.abs(arc.ry - SPHERE_RADIUS) <= 1e-3)
          }
          return false
        })
        .reduce((sum, primitive) => {
          if (primitive.kind !== 'path') return sum + primitive.length
          const arcs = (primitive.arcs ?? []).filter(arc =>
            Math.abs(arc.rx - SPHERE_RADIUS) <= 1e-3 && Math.abs(arc.ry - SPHERE_RADIUS) <= 1e-3)
          return sum + arcs.reduce((inner, arc) => inner + arc.length, 0)
        }, 0)
      expectWithin1Percent(silhouette, expectedSphereOutline(view), `${view} sphere silhouette`)
    }
  }, 300_000)

  it('draws the plain cylinder outline complete in every named view', async () => {
    const views = await renderViews(cylinderSpec(), 'cylinder')
    for (const view of VIEWS) {
      const { svg, message } = views.get(view)!
      expect(message, `${view}: no render-drop warning`).toBeUndefined()
      const total = visiblePrimitives(svg).reduce((sum, primitive) => sum + primitive.length, 0)
      expectWithin1Percent(total, expectedCylinderOutline(view), `${view} cylinder outline`)
    }
  }, 300_000)
})
