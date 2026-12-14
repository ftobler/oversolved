// The phase-2 engine boundary: `PartEngine.open` is the load gate, and the
// opened document's JSON and hash are the ones the TypeScript editor parses and
// the drive compares against. The loader suites drive the same gate through
// `docSchema`; this file pins the boundary itself.

import { describe, it, expect } from 'vitest'
import { parse as parseYaml } from 'yaml'
import { migratePartDocument, openPartDocument } from '@/persistence/partLoad'
import {
  ALL_HISTORICAL_ASSEMBLY_DOCS,
  ALL_HISTORICAL_PART_DOCS,
  CURRENT_V10_PART_EXPRESSION,
  LEGACY_V0_PART,
} from '@/persistence/__fixtures__/historicalDocs'
import { docHashOf } from '@/drive/docHash'

function openText(text: string, kind: 'part' | 'assembly') {
  return openPartDocument(JSON.stringify(parseYaml(text)), kind)
}

describe('PartEngine.open', () => {
  for (const fixture of ALL_HISTORICAL_PART_DOCS) {
    it(`opens and hashes the historical part ${fixture.name}`, () => {
      const opened = openText(fixture.text, 'part')
      expect(opened.ok).toBe(true)
      if (!opened.ok) return
      try {
        expect(opened.engine.kind()).toBe('part')
        const doc = JSON.parse(opened.engine.doc_json())
        expect(opened.engine.doc_hash()).toBe(docHashOf(doc))
      } finally {
        opened.engine.free()
      }
    })
  }

  for (const fixture of ALL_HISTORICAL_ASSEMBLY_DOCS) {
    it(`opens and hashes the historical assembly ${fixture.name}`, () => {
      const opened = openText(fixture.text, 'assembly')
      expect(opened.ok).toBe(true)
      if (!opened.ok) return
      try {
        expect(opened.engine.kind()).toBe('assembly')
        const doc = JSON.parse(opened.engine.doc_json())
        expect(opened.engine.doc_hash()).toBe(docHashOf(doc))
      } finally {
        opened.engine.free()
      }
    })
  }

  it('keeps an expression dimension value as typed and a number unchanged', () => {
    const opened = openText(CURRENT_V10_PART_EXPRESSION.text, 'part')
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    try {
      const doc = JSON.parse(opened.engine.doc_json())
      const constraints = doc.features.find((f: { id: string }) => f.id === 'sk1').constraints
      expect(constraints.find((c: { id: string }) => c.id === 'c_expr').value).toBe('width/2')
      expect(constraints.find((c: { id: string }) => c.id === 'c_num').value).toBe(12)
    } finally {
      opened.engine.free()
    }
  })

  it('reports the rungs it ran', () => {
    const opened = openText(LEGACY_V0_PART.text, 'part')
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    try {
      expect(JSON.parse(opened.engine.migrations_json())).toEqual([
        'sketch-plane-front',
        'drop-dead-axis-constraints',
        'plural-body-picks',
        'drop-redundant-inline-step-payload',
      ])
    } finally {
      opened.engine.free()
    }
  })

  it('throws a named report for a refused document', () => {
    const opened = openPartDocument(
      JSON.stringify({ version: 1, kind: 'part', features: [{ kind: 'sketch' }] }),
      'part',
    )
    expect(opened.ok).toBe(false)
    if (opened.ok) return
    expect(opened.report.stage).toBe('validate')
    expect(opened.report.code).toBe('refused')
    expect(opened.report.field).toBe('features[0].id')
    expect(opened.report.message).toBe('must be a non-empty id string, got a undefined')
    expect(opened.report.diagnostics).toHaveLength(1)
  })

  it('names a parse failure as its own stage', () => {
    const opened = openPartDocument('{', 'part')
    expect(opened.ok).toBe(false)
    if (opened.ok) return
    expect(opened.report.stage).toBe('parse')
    expect(opened.report.field).toBeUndefined()
  })

  it('migrates alone through the same rungs', () => {
    const migrated = migratePartDocument(
      JSON.stringify({ features: [{ id: 't1', kind: 'transform', transform: { body: '@b1' } }] }),
      1,
    )
    expect(migrated.ok).toBe(true)
    if (!migrated.ok) return
    expect(migrated.migrations).toEqual(['plural-body-picks'])
    expect(JSON.parse(migrated.json).features[0].transform.bodies).toEqual(['@b1'])
  })
})
