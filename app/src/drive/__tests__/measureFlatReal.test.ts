// @vitest-environment node
//
// The MCP on-request flatten over a real document: a plain plate flattens to
// its face area, the outline option adds its four lines, and an entered
// thickness that disagrees refuses with the K6 text (no UUID in it).
//
// This drives the kernel op the MCP `measure` tool calls; the tool schema and
// argument parsing are covered by mcpServer.test.ts.

import { describe, expect, it } from 'vitest'
import { loadOcc, occInstalled } from '@/kernel/occ/loadOcc'
import { loadSolver } from '@/wasm-kernel/loadSolver'
import { loadTopology } from '@/wasm-kernel/loadTopology'
import { setOccLoader } from '@/kernel/solveLocally'
import { setSketchSolver, setSketchTopology } from '@/kernel/features/sketch'
import { setSheetRecognizeBytes, setSheetCodesBytes } from '@/kernel/sheet/sheetCore'
import { loadSheetCodes, loadSheetRecognize } from '@/wasm-kernel/loadSheet'
import { exportFlatDxfHeadless, measureHeadless, selectHeadless, seedBuiltins } from '@/drive/headlessOps'
import { stripPartDoc } from '@/kernel/sheet/__fixtures__/partDocs'
import type { PartDoc } from '@/types/cad'

const oc = occInstalled()
const solveBytes = loadSolver()
if (oc && solveBytes) {
  setOccLoader(loadOcc)
  setSketchSolver(solveBytes)
  setSketchTopology(loadTopology())
}
setSheetRecognizeBytes(loadSheetRecognize())
setSheetCodesBytes(loadSheetCodes())
const ready = oc && solveBytes

function rectSketch(sketchId: string, w: number, h: number): Record<string, unknown> {
  return {
    id: sketchId,
    kind: 'sketch',
    label: 'Rectangle',
    plane: '@builtin_plane_front',
    entities: [
      { id: 'bottom', kind: 'line' },
      { id: 'right', kind: 'line' },
      { id: 'top', kind: 'line' },
      { id: 'left', kind: 'line' },
    ],
    initial: { bottom: [0, 0, w, 0], right: [w, 0, w, h], top: [w, h, 0, h], left: [0, h, 0, 0] },
    constraints: [
      { id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
      { id: 'c2', kind: 'coincident', a: { entity: 'right', point: 'end' }, b: { entity: 'top', point: 'start' } },
      { id: 'c3', kind: 'coincident', a: { entity: 'top', point: 'end' }, b: { entity: 'left', point: 'start' } },
      { id: 'c4', kind: 'coincident', a: { entity: 'left', point: 'end' }, b: { entity: 'bottom', point: 'start' } },
      { id: 'c5', kind: 'horizontal', target: { entity: 'bottom' } },
      { id: 'c6', kind: 'horizontal', target: { entity: 'top' } },
      { id: 'c7', kind: 'vertical', target: { entity: 'right' } },
      { id: 'c8', kind: 'vertical', target: { entity: 'left' } },
      { id: 'c9', kind: 'length', target: { entity: 'bottom' }, value: w },
      { id: 'c10', kind: 'length', target: { entity: 'left' }, value: h },
    ],
  }
}

function plateDoc(): PartDoc {
  return seedBuiltins({
    version: 1,
    kind: 'part',
    features: [
      rectSketch('sk1', 100, 60),
      { id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', distance: 2, direction: 'normal', operation: 'new' } },
    ],
  } as unknown as PartDoc)
}

async function topFaceQuery(doc: PartDoc): Promise<string> {
  const selected = await selectHeadless(doc, { kind: 'face', where: { parallel: [0, 0, 1] } }, { docId: 'flat-select' })
  expect(selected).not.toBeNull()
  expect(selected!.queries.length).toBeGreaterThan(0)
  return selected!.queries[0]
}

describe.skipIf(!ready)('measure flat over a real document', () => {
  it('a plate flattens to its face area, one panel and no bend', async () => {
    const doc = plateDoc()
    const query = await topFaceQuery(doc)
    const measured = await measureHeadless(doc, { docId: 'flat-plate', flat: { face: query } })
    expect(measured).not.toBeNull()
    expect(measured!.flat?.ok).toBe(true)
    const flat = measured!.flat!
    if (!flat.ok) throw new Error(flat.refusal.text)
    expect(flat.thickness).toBeCloseTo(2, 9)
    expect(flat.area).toBeCloseTo(6000, 6)
    expect(flat.panels).toHaveLength(1)
    expect(flat.bend_table).toHaveLength(0)
    expect(flat.min_web).toBeGreaterThan(0)
  }, 240_000)

  it('outline adds four source-named lines', async () => {
    const doc = plateDoc()
    const query = await topFaceQuery(doc)
    const measured = await measureHeadless(doc, { docId: 'flat-outline', flat: { face: query, outline: true } })
    const flat = measured!.flat!
    if (!flat.ok) throw new Error(flat.refusal.text)
    expect(flat.outline).toHaveLength(4)
    // Every source query resolves through select to one of the body's edges.
    const edges = await selectHeadless(doc, { kind: 'edge' }, { docId: 'flat-select-edges' })
    expect(edges).not.toBeNull()
    const known = new Set(edges!.queries)
    for (const line of flat.outline!) {
      expect(line.kind).toBe('line')
      expect(line.source).not.toBeNull()
      expect(known.has(line.source!)).toBe(true)
    }
    expect(flat.holes).toEqual([])
  }, 240_000)

  it('names an L panel and its bend by a query, not by a canonical index', async () => {
    // Canonical indices and the renderer's face/edge order differ on an L. The
    // reply pairs each panel and bend with a query that must resolve to the
    // role row of that same element.
    const doc = stripPartDoc([[0, 0], [49, 0], [49, 29]], [0, 3, 0], 2, 40)
    const faces = await selectHeadless(doc, { kind: 'face' }, { docId: 'flat-l-select' })
    expect(faces?.items.length).toBeGreaterThan(0)
    // The largest flat face is a leg's skin; an end cap is the L-shaped
    // cross-section and is smaller.
    const largest = [...faces!.items]
      .filter((item) => item.kind === 'face')
      .sort((a, b) => ((a.geometry as { area?: number }).area ?? 0) - ((b.geometry as { area?: number }).area ?? 0))
      .pop()!
    const measured = await measureHeadless(doc, {
      docId: 'flat-l', flat: { face: largest.query },
    })
    const flat = measured!.flat!
    if (!flat.ok) throw new Error(flat.refusal.text)
    expect(flat.panels).toHaveLength(2)
    expect(flat.bend_table).toHaveLength(1)
    const roleOf = (query: string) => flat.roles.face_roles.find((row) => row.face === query)
    for (const panel of flat.panels) expect(roleOf(panel)?.role).toBe('a_skin')
    const bend = roleOf(flat.bend_table[0].bend)
    expect(bend?.role).toBe('a_skin')
    expect(bend?.bend).not.toBeNull()
  }, 240_000)

  it('a disagreeing entered thickness refuses with the face named and no UUID', async () => {
    const doc = plateDoc()
    const query = await topFaceQuery(doc)
    const measured = await measureHeadless(doc, { docId: 'flat-mismatch', flat: { face: query, thickness: 1.5 } })
    const flat = measured!.flat!
    expect(flat.ok).toBe(false)
    if (flat.ok) return
    expect(flat.refusal.text).toMatch(/thickness/)
    // The text names the measured face by its user query, which may be the
    // opposite skin from the fixed face the caller passed.
    if (flat.refusal.faces.length > 0) expect(flat.refusal.text).toContain(flat.refusal.faces[0])
    // The query token may carry the canonical UUID after a `|`, but a bare\n    // UUID must never be the whole label.\n    expect(flat.refusal.text).not.toMatch(/(?:^|[^|])\\bu_[0-9a-f]{6,}\\b/)
    expect(flat.refusal.measured).toBeCloseTo(2, 9)
    expect(flat.refusal.expected).toBeCloseTo(1.5, 9)
  }, 240_000)

  it('a face picked before the sketch gained a second area still flattens and exports', async () => {
    const face = await topFaceQuery(plateDoc())
    const two = plateDoc()
    const sketch = two.features!.find((f) => f.id === 'sk1') as unknown as {
      entities: { id: string; kind: string }[]; initial: Record<string, number[]>
    }
    sketch.entities.push({ id: 'island', kind: 'circle' })
    sketch.initial.island = [150, 30, 10]
    const measured = await measureHeadless(two, { flat: { face } })
    expect(measured!.flat!.ok).toBe(true)
    if (!measured!.flat!.ok) throw new Error('unreachable')
    expect(measured!.flat!.area).toBeCloseTo(6000, 4)
    expect((await exportFlatDxfHeadless(two, { face, partName: 'plate' }))?.bytes).not.toBeNull()
  }, 240_000)
})
