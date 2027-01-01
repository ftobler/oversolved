// @vitest-environment node
//
// The projection's accounting invariant: every raw HLR segment is either
// emitted into the DVP or dropped for one named reason (a degenerated edge, a
// section edge, or a periodic seam). Nothing may vanish silently, so a segment
// that is neither matched nor classified fails by naming its view, class and
// source. The fixture list and the regression corpus both run it.

import { beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { setSketchSolver, resetSketchSolver } from '../../features/sketch'
import { runEphemeralBuild } from '../../solveLocally'
import { projectShapes, type HlrRaw } from '../../occ/hlr'
import { isKernelTrap } from '../../errors'
import type { OccShape } from '../../occ/occTypes'
import type { PartResult } from '../../../types/cad'
import { sourceTableForBody, type BodySourceTable } from '../sourceTables'
import { projectViews } from '../projectViews'
import { decodeDvp } from '../dvpCodec'
import { canonicalArcParams } from '../canonicalArc'
import { tubeOutline, type TubeSeam } from '../tubeOutline'
import { HLR_OUTLINE, HLR_SEWN, HLR_SMOOTH, HLR_VISIBLE } from '../types'
import { FOUR_VIEWS, fixtureSpecs, installProjectionKernel, oc, solveBytes } from './projectTestUtils'

const CORPUS = fileURLToPath(new URL('../../../wasm-kernel/regression-baseline.json', import.meta.url))

/** A multiset key for a piece's drawn shape: class, curve kind and parameters. */
function pieceKey(cls: number, curve: number, params: ArrayLike<number>): string {
  return `${cls}|${curve}|${Array.from(params).join(',')}`
}

function rawKeys(raw: HlrRaw): Map<string, number[]> {
  const keys = new Map<string, number[]>()
  for (let i = 0; i < raw.segClass.length; i++) {
    // The DVP stores every conic counter-clockwise, so a raw clockwise piece is
    // keyed in that same canonical form to match its emitted copy.
    const params = Array.from(raw.params.subarray(raw.segParamStart[i], raw.segParamStart[i + 1]))
    const key = pieceKey(raw.segClass[i], raw.segCurve[i], canonicalArcParams(raw.segCurve[i], params))
    const rows = keys.get(key)
    if (rows === undefined) keys.set(key, [i])
    else rows.push(i)
  }
  return keys
}

function dvpKeys(segments: ReturnType<typeof decodeDvp>['segments']): Map<string, number> {
  const keys = new Map<string, number>()
  for (const segment of segments) {
    // The tangent-outline relabel adds the outline bit to an edge-sourced
    // smooth piece (HLR itself outlines only face sources), so the emitted copy
    // is keyed with the class the raw piece carried.
    const promoted = segment.sourceKind === 0 && (segment.cls & HLR_SMOOTH) !== 0 && (segment.cls & HLR_OUTLINE) !== 0
    const key = pieceKey(promoted ? segment.cls & ~HLR_OUTLINE : segment.cls, segment.curve, segment.params)
    keys.set(key, (keys.get(key) ?? 0) + 1)
  }
  return keys
}

/** Why this raw piece never reached the DVP, or null if its loss is not named. */
function dropReason(raw: HlrRaw, tables: readonly BodySourceTable[], index: number): string | null {
  const table = tables[raw.segShape[index]]
  if (table === undefined) return `body ${raw.segShape[index]} has no source table`
  const source = raw.segSource[index]
  if (raw.segSourceKind[index] === 0) {
    const edge = table.edgeByCanon[source]
    if (edge === undefined || edge < 0) return 'degenerated edge'
    const query = table.edgeQueries[edge]
    if (query.startsWith('section:')) return 'section edge'
    if (table.hiddenEdges.has(edge)) return 'seam'
    return `edge ${query} is missing from the DVP`
  }
  const face = table.faceByCanon[source]
  if (face === undefined || face < 0) return `canonical face ${source} is missing`
  return `outline face ${table.faceQueries[face]} is missing from the DVP`
}

/**
 * Attribute every raw piece of one view. A matched piece was emitted; an
 * unmatched piece must name a permitted drop. An unmatched DVP segment is an
 * invented line, which is a failure too. The pieces of a torus seam stand for
 * the raw ones of its edge, so they are accounted first, each exactly once.
 */
function accountView(
  label: string,
  frame: number,
  raw: HlrRaw,
  seams: readonly TubeSeam[],
  tables: readonly BodySourceTable[],
  dvpSegments: ReturnType<typeof decodeDvp>['segments'],
): string[] {
  const failures: string[] = []
  const dvp = dvpKeys(dvpSegments)
  for (const { visible, curve, params } of seams.flatMap(seam => seam.pieces)) {
    const key = pieceKey(visible ? HLR_SEWN | HLR_VISIBLE : HLR_SEWN, curve, params)
    const emitted = dvp.get(key) ?? 0
    if (emitted === 0) failures.push(`${label}/view ${frame}: seam piece ${key} is not emitted`)
    dvp.set(key, emitted - 1)
  }
  const rawKeysByPiece = rawKeys(raw)
  for (const [key, rows] of rawKeysByPiece) {
    const emitted = Math.max(0, dvp.get(key) ?? 0)
    const matched = Math.min(emitted, rows.length)
    dvp.set(key, emitted - matched)
    if (matched === rows.length) continue
    for (const index of rows.slice(matched)) {
      const reason = dropReason(raw, tables, index)
      if (reason === null) {
        failures.push(`${label}/view ${frame}: raw piece class ${raw.segClass[index]} sourceKind ${raw.segSourceKind[index]} source ${raw.segSource[index]} is not emitted and has no drop reason`)
      } else if (reason.includes('missing')) {
        failures.push(`${label}/view ${frame}: ${reason} (class ${raw.segClass[index]})`)
      }
    }
  }
  for (const [key, count] of dvp) {
    if (count > 0) failures.push(`${label}/view ${frame}: DVP has ${count} invented piece(s) ${key}`)
  }
  return failures
}

describeReal('projection drop accounting (real OCC)', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => {
    resetSketchSolver()
    setSketchSolver(solveBytes!)
    installProjectionKernel()
  })

  // Build once, project each view raw, and return the source tables.
  async function account(spec: Record<string, unknown>, views = FOUR_VIEWS): Promise<string[]> {
    const built = await runEphemeralBuild(spec, undefined, (source) => {
      const payloads = source.response.bodies as Record<string, PartResult | undefined>
      const tables: BodySourceTable[] = []
      const solids: OccShape[] = []
      for (const [bodyId, body] of Object.entries(source.store)) {
        if (body.shape === null) continue
        const part = payloads[bodyId]
        if (part === undefined) throw new Error(`body ${bodyId} has no render payload`)
        const solid = source.table.get<OccShape>(body.shape)
        tables.push(sourceTableForBody(source.oc, source.scope, solid, { ...part, id: bodyId }, tables.length))
        solids.push(solid)
      }
      const frames = views.map((frame) => {
        const options = { hidden: true, smooth: true, sewn: true, outline: true }
        try {
          const raw = projectShapes(source.oc, source.scope, solids, frame, { ...options, algo: 'exact' as const })
          return { raw, seams: tubeOutline(source.oc, source.scope, tables, solids, raw, frame).flat() }
        } catch (error) {
          // The projection falls back to poly on an ordinary refusal; account
          // the same run the view actually drew. A trap poisons the module.
          if (isKernelTrap(error)) throw error
          return { raw: projectShapes(source.oc, source.scope, solids, frame, { ...options, algo: 'poly' as const }), seams: [] }
        }
      })
      return { frames, tables } satisfies { frames: { raw: HlrRaw; seams: TubeSeam[] }[]; tables: BodySourceTable[] }
    })
    if (built === null) return ['OCC is unavailable']
    const result = await projectViews(spec, undefined, views, [], 1)
    expect(result, 'the fixture must project').not.toBeNull()
    const failures: string[] = []
    built.frames.forEach((frame, index) => {
      const dvp = decodeDvp(result!.projections[index]!)
      failures.push(...accountView('fixture', index, frame.raw, frame.seams, built.tables, dvp.segments))
    })
    return failures
  }

  it('accounts every segment of every fixture view', async () => {
    const specs = await fixtureSpecs()
    const failures: string[] = []
    for (const [name, { spec }] of Object.entries(specs)) {
      const rows = await account(spec)
      failures.push(...rows.map(row => `${name}: ${row}`))
    }
    expect(failures, failures.join('\n')).toEqual([])
  }, 300_000)

  it('accounts every segment of the regression corpus', async () => {
    const entries = JSON.parse(readFileSync(CORPUS, 'utf8')) as { label: string; ok: boolean; spec: Record<string, unknown> }[]
    const failures: string[] = []
    let documents = 0
    for (const entry of entries) {
      if (!entry.ok) continue
      let rows: string[]
      try {
        rows = await account(entry.spec)
      } catch (error) {
        // A document the build already refuses is not this test's subject.
        if (error instanceof Error && /projection: body .* has no (render payload|minted query)/.test(error.message)) continue
        throw error
      }
      documents++
      failures.push(...rows.map(row => `${entry.label}: ${row}`))
    }
    expect(documents, 'the corpus must build at least one solid document').toBeGreaterThan(0)
    expect(failures, failures.join('\n')).toEqual([])
  }, 600_000)
})
