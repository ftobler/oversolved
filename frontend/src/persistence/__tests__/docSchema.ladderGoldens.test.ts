// @vitest-environment node
//
// The ladder's golden generators. Every rung's TypeScript implementation is run
// alone over a corpus of stored shapes; its input, output and warnings are
// written to `part-core/tests/fixtures/ladder/<rung>.json`. The Rust golden test
// reads those files, and this test doubles as the drift check while both
// implementations exist: without LADDER_UPDATE it regenerates in memory and
// compares.
//
// LADDER_UPDATE=1 npx vitest run src/persistence/__tests__/docSchema.ladderGoldens.test.ts
import { describe, it, expect, vi } from 'vitest'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { MIGRATION_STEPS_FOR_TEST } from '@/persistence/docSchema'
import {
  ALL_HISTORICAL_ASSEMBLY_DOCS,
  ALL_HISTORICAL_PART_DOCS,
} from '../__fixtures__/historicalDocs'

type Dict = Record<string, unknown>

interface GoldenCase {
  name: string
  input: unknown
  output: unknown
  count: number
  log: string[]
}

interface GoldenFixture {
  rung: string
  to: number
  cases: GoldenCase[]
}

const FIXTURES = join(__dirname, '../../../../part-core/tests/fixtures/ladder')
const UPDATE = process.env.LADDER_UPDATE === '1'

const refA = { part: '__assembly', anchor: '__assembly/AssemblyOrigin' }
const refB = { part: 'hA', anchor: 'hA/origin' }

// The shapes the stored corpus does not carry but a rung exists for. Each one is
// a document a writer of the retired shape could have saved; the rung narrows
// what it touches, so the rest of the row is deliberately minimal.
const TARGETED: Array<{ name: string; value: Dict }> = [
  {
    name: 'retired pattern with a singular source',
    value: {
      version: 8,
      features: [
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 5 } },
        { id: 'a1', kind: 'pattern', pattern: { source_feature: '@ex1', count_x: 4, count_y: 2, pitch_x: 15, pitch_y: 9 } },
      ],
    },
  },
  {
    name: 'retired circular pattern with a step angle',
    value: {
      features: [
        { id: 'a1', kind: 'pattern', pattern: { source_body: '@ex1', mode: 'circular', count_x: 6, step_angle: 30, skip: [3, [2, 0], 'x'] } },
      ],
    },
  },
  {
    name: 'instance pattern with the retired sketch field',
    value: {
      features: [
        { id: 'ip1', kind: 'instance_pattern', instance_pattern: { sketch: '@sk1', targets: ['@sk1', '@e1'] } },
        { id: 'ip2', kind: 'instance_pattern', instance_pattern: { sketch: '@sk2' } },
      ],
    },
  },
  {
    name: 'point-first line distance',
    value: {
      features: [{
        id: 'sk1', kind: 'sketch',
        initial: { l1: [0, 0, 10, 0], p1: [2, 3], c1: [5, 5, 2] },
        entities: [{ id: 'l1', kind: 'line' }, { id: 'p1', kind: 'point' }, { id: 'c1', kind: 'circle' }],
        constraints: [
          { id: 'd1', kind: 'line_distance', a: '$p1', b: '$l1', value: 4 },
          { id: 'd2', kind: 'line_distance', a: '$c1', b: '$l1', value: 4 },
          { id: 'd3', kind: 'line_distance', a: '$l1', b: '$p1', value: 4 },
        ],
      }],
    },
  },
  {
    name: 'projection-as-entity sources',
    value: {
      features: [{
        id: 'sk1', kind: 'sketch',
        entities: [
          { id: 'e1', kind: 'projected_line', source: '?4;@ex1:flatface' },
          { id: 'e2', kind: 'line', source: '$l0' },
          { id: 'e3', kind: 'projected_circle', source: 7 },
        ],
      }],
    },
  },
  {
    name: 'rotating limits beyond the half turn',
    value: {
      version: 4,
      kind: 'assembly',
      features: [
        { id: 'm1', kind: 'mate', mate: { kind: 'rotating', ref_a: refA, ref_b: refB, limit_min: 190, limit_max: 270 } },
        { id: 'm2', kind: 'mate', mate: { kind: 'rotating', ref_a: refA, ref_b: refB, limit_min: -270, limit_max: 170 } },
      ],
    },
  },
  {
    name: 'flat feature params',
    value: {
      features: [
        { id: 'ex1', kind: 'extrude', distance: 6, operation: 'new' },
        { id: 'ex2', kind: 'extrude', distance: 9, extrude: { distance: 6, direction: 'normal' } },
        { id: 'pl1', kind: 'plane', offset: 4, definition: { mode: 'offset' } },
      ],
    },
  },
  {
    name: 'feature refs in the local dollar spelling',
    value: {
      features: [
        { id: 'sk1', kind: 'sketch' },
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '$sk1', distance: 5 } },
        { id: 'sw1', kind: 'sweep', sweep: { sketch: ['$sk1'], path: '$sk1' } },
      ],
    },
  },
  {
    name: 'dead axis constraints',
    value: {
      version: 1,
      features: [{
        id: 'Sketch1', kind: 'sketch',
        initial: { line1: [0, 0, 10, 0], circ1: [5, 5, 3], pt1: [1, 2], pt2: [3, 4], line1end: [1, 1, 2, 2] },
        entities: [
          { id: 'line1', kind: 'line' },
          { id: 'circ1', kind: 'circle' },
          { id: 'pt1', kind: 'point' },
          { id: 'pt2', kind: 'point' },
          { id: 'line1end', kind: 'line' },
        ],
        constraints: [
          { id: 'c_dead', kind: 'vertical', a: '$circ1', b: '$line1' },
          { id: 'c_dead2', kind: 'horizontal', a: '$circ1', b: '$pt1' },
          { id: 'c_dead3', kind: 'vertical', a: '$line1end', b: '$pt1' },
          { id: 'c_ok', kind: 'vertical', a: '$pt1', b: '$line1start' },
          { id: 'c_ok2', kind: 'horizontal', target: '$line1' },
          { id: 'c_coin', kind: 'coincident', a: '$circ1', b: '$line1' },
        ],
      }],
    },
  },
  {
    name: 'singular body picks',
    value: {
      version: 1,
      features: [
        { id: 't1', kind: 'transform', transform: { body: '@body_ex1', operation: 'new' } },
        { id: 't2', kind: 'transform', transform: { bodies: ['@body_ex2'], body: '@body_ex1' } },
        { id: 'db1', kind: 'delete_body', delete_body: { body: '' } },
      ],
    },
  },
  {
    name: 'inline step payload beside a registry file',
    value: {
      features: [
        { id: 'is1', kind: 'import_step', file_id: 'file-abc', file_data: 'AAA=' },
        { id: 'is2', kind: 'import_step', file_data: 'AAA=' },
      ],
    },
  },
]

function corpus(): Array<{ name: string; value: Dict }> {
  const docs: Array<{ name: string; value: Dict }> = []
  for (const fixture of [...ALL_HISTORICAL_PART_DOCS, ...ALL_HISTORICAL_ASSEMBLY_DOCS]) {
    docs.push({ name: fixture.name, value: parseYaml(fixture.text) as Dict })
  }
  return [...docs, ...TARGETED]
}

function generate(): GoldenFixture[] {
  const byRung = new Map<string, GoldenFixture>()
  for (const step of MIGRATION_STEPS_FOR_TEST) {
    byRung.set(step.id, { rung: step.id, to: step.to, cases: [] })
  }
  for (const base of corpus()) {
    const doc = structuredClone(base.value)
    for (const step of MIGRATION_STEPS_FOR_TEST) {
      const input = structuredClone(doc)
      const log: string[] = []
      const warn = vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => {
        log.push(args.map(arg => String(arg)).join(' '))
      })
      let count = 0
      try {
        count = step.apply(doc)
      } finally {
        warn.mockRestore()
      }
      if (count <= 0) continue
      const fixture = byRung.get(step.id)!
      fixture.cases.push({
        name: `${base.name}: ${step.id} ${fixture.cases.length + 1}`,
        input,
        output: structuredClone(doc),
        count,
        log,
      })
    }
  }
  return [...byRung.values()]
}

describe('the rung goldens', () => {
  it('every rung has at least one stored case and matches its fixture', () => {
    const fixtures = generate()
    const empty = fixtures.filter(fixture => fixture.cases.length === 0).map(fixture => fixture.rung)
    expect(empty).toEqual([])
    if (UPDATE) mkdirSync(FIXTURES, { recursive: true })
    for (const fixture of fixtures) {
      const path = join(FIXTURES, `${fixture.rung}.json`)
      const text = `${JSON.stringify(fixture, null, 2)}\n`
      if (UPDATE) {
        writeFileSync(path, text)
        continue
      }
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(fixture)
    }
  })
})
