// The expression table is a hand-kept mirror of the editor schemas and of the
// Rust rename walk. These guards fail when a new number field is added to a
// schema without teaching the resolver (typed `2+2` in the box then fails at
// the leaf as "must be a number"), or when the Rust table drifts from this one.

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EDITOR_SCHEMAS } from '@/components/editors/featureEditorSchemas'
import { EXPR_FIELDS_BY_KIND, isExprFieldKind, type ExprFieldKind } from '@/kernel/evalExpr'
import { EXPR_SUBKEY_BY_KIND } from '@/kernel/featureExpressions'

// Number cells deliberately kept as plain numbers rather than expressions.
const NUMBER_ONLY_KEYS = new Set([
  // The transform panel's vector translation and Euler triple are plain number
  // cells; only its scalar rotation_angle and scale take expressions today.
  'transform.translation',
  'transform.rotation_euler',
  // The thread draft cells are evaluated by the write handler itself and
  // stored nested in the thread or mark spec, never as sub-dict keys.
  'hole._thread_diameter',
  'hole._thread_pitch',
  'surface_mark._mark_diameter',
  'surface_mark._mark_pitch',
  'surface_mark._knurl_pitch',
])

describe('editor number fields and the expression table', () => {
  it('lists every number field in EXPR_FIELDS_BY_KIND under the schema subKey', () => {
    const missing: string[] = []
    const allow = new Set(NUMBER_ONLY_KEYS)
    for (const [kind, schema] of Object.entries(EDITOR_SCHEMAS)) {
      const numberKeys = [...new Set(schema.fields
        .filter((field) => field.type === 'number')
        .map((field) => field.key))]
      if (numberKeys.length === 0) continue
      const listed = isExprFieldKind(kind) ? EXPR_FIELDS_BY_KIND[kind] : undefined
      if (listed === undefined) {
        for (const key of numberKeys) {
          const name = `${kind}.${key}`
          if (allow.delete(name)) continue
          missing.push(`${name} (kind has no expression row)`)
        }
        continue
      }
      expect(EXPR_SUBKEY_BY_KIND[kind as ExprFieldKind], kind).toBe(schema.subKey)
      for (const key of numberKeys) {
        const name = `${kind}.${key}`
        if (allow.delete(name)) continue
        if (!(listed as readonly string[]).includes(key)) missing.push(`${name} (not in EXPR_FIELDS_BY_KIND)`)
      }
    }
    expect(missing).toEqual([])
    expect([...allow]).toEqual([])
  })

  it('keeps each schema subKey equal to EXPR_SUBKEY_BY_KIND', () => {
    for (const kind of Object.keys(EXPR_FIELDS_BY_KIND)) {
      if (!(kind in EDITOR_SCHEMAS)) continue
      expect(EXPR_SUBKEY_BY_KIND[kind as ExprFieldKind], kind).toBe(EDITOR_SCHEMAS[kind].subKey)
    }
  })

  it('keeps deduced fields scalar, never array cells', () => {
    const combined: string[] = []
    for (const [kind, schema] of Object.entries(EDITOR_SCHEMAS)) {
      for (const field of schema.fields) {
        if (field.type !== 'number' || field.deduced === undefined) continue
        if (field.arrayField != null || field.arrayIndex != null) {
          combined.push(`${kind}.${field.key}`)
        }
      }
    }
    expect(combined).toEqual([])
  })
})

function rustExpressionTable(): Map<string, { subKey: string; fields: string[] }> {
  const source = readFileSync(
    join(__dirname, '../../../../../part-core/src/mutations/names.rs'), 'utf8',
  )
  const start = source.indexOf('fn expression_fields')
  const end = source.indexOf('fn is_identifier_start', start)
  expect(start, 'names.rs has expression_fields').toBeGreaterThanOrEqual(0)
  expect(end, 'names.rs has is_identifier_start after expression_fields').toBeGreaterThan(start)
  const region = source.slice(start, end)
  const arms = new Map<string, { subKey: string; fields: string[] }>()
  const armRe = /"([a-z_]+)"\s*=>\s*\(\s*"([a-z_]*)"\s*,\s*&\[([^\]]*)\]/g
  for (const match of region.matchAll(armRe)) {
    const fields = [...match[3].matchAll(/"([^"]+)"/g)].map((field) => field[1])
    arms.set(match[1], { subKey: match[2], fields })
  }
  return arms
}

describe('the Rust expression table mirrors the TypeScript one', () => {
  it('matches every row and field', () => {
    const rust = rustExpressionTable()
    for (const [kind, row] of rust) {
      expect(isExprFieldKind(kind), `Rust expression_fields row ${kind}`).toBe(true)
      const tsk = kind as ExprFieldKind
      expect(row).toEqual({
        subKey: EXPR_SUBKEY_BY_KIND[tsk],
        fields: [...EXPR_FIELDS_BY_KIND[tsk]],
      })
    }
    for (const kind of Object.keys(EXPR_FIELDS_BY_KIND)) {
      expect(rust.has(kind), `Rust expression_fields is missing ${kind}`).toBe(true)
    }
  })
})
