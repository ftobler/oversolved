// The bundle's sheet payload (phase 5): a tracked or frozen body carries its 2D
// flat, bend table, thickness and K; an inch part is scaled to the assembly's
// millimetre frame without changing K or any angle; the schema bump makes a
// pre-sheet bundle a cache miss.

import { describe, it, expect } from 'vitest'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import {
  BUNDLE_SCHEMA,
  scaleBundleToMillimetres,
  scaleBundleSheet,
  toPartBundle,
  type BundleSheet,
} from '../partBundle'
import type { PartResult } from '@/types/cad'
import type { SheetResult } from '../sheet/sheetState'
import type { FlatPattern } from '../sheet/sheetTypes'
import { bundleCacheGet, bundleCachePut, resetBundleDbConnection } from '../bundleCache'

function flat(): FlatPattern {
  return {
    outer: [
      { kind: 'line', a: [0, 0], b: [10, 0], source_edge: 'e1' },
      { kind: 'arc', centre: [5, 5], radius: 5, start_angle: 0, end_angle: Math.PI, ccw: true, source_edge: 'e2' },
    ],
    holes: [[{ kind: 'line', a: [2, 2], b: [4, 2], source_edge: 'e3' }]],
    bend_lines: [{ bend: 0, kind: 'centre', a: [0, 1], b: [10, 1] }],
    forms: [],
    bend_table: [{
      bend: 0,
      angle_deg: 90,
      inner_radius: 2,
      direction: 'up',
      k: 0.44,
      ba: 3.016,
      bend_deduction: 1,
      outer_setback: 2,
    }],
    fixed_frame: { rot: [1, 0, 0, 0, 1, 0, 0, 0, 1], trans: [10, 20, 0] },
    area: 100,
    bbox: [[0, 0], [10, 10]],
    min_web: 3,
  }
}

function sheetResult(): SheetResult {
  return {
    body: 'b1',
    start: 'sm1',
    status: 'tracked',
    seed: {
      fixed_face: 'f1', k: 0.44, thickness: null, default_radius: null,
      rips: [], bend_k: [], previous: { panels: [], bends: [] },
    },
    model: {
      thickness: 2, k_factor: 0.44, default_radius: 2, fixed_panel: 0,
      panels: [], bends: [], rips: [], forms: [], tolerance: 2e-5,
    },
    flat: flat(),
    roles: { face_roles: [], edge_roles: [] },
    notes: [],
    face_uuids: [],
    edge_uuids: [],
  }
}

const PART: PartResult = { id: 'b1', created_by: 'ex1', modified_by: [] }

describe('the bundle sheet payload', () => {
  it('carries the flat, bend table, thickness and K of a tracked body', () => {
    const bundle = toPartBundle('doc', 'hash', { b1: PART }, undefined, { b1: sheetResult() })
    const sheet = bundle.bodies[0].sheet
    expect(sheet).toBeDefined()
    expect(sheet?.thickness).toBe(2)
    expect(sheet?.k).toBe(0.44)
    expect(sheet?.flat.outer).toHaveLength(2)
    expect(sheet?.bend_table).toHaveLength(1)
  })

  it('carries none for an ended-final body, whose flat is a request', () => {
    const final = { ...sheetResult(), status: 'ended_final' as const, model: null, flat: null }
    const bundle = toPartBundle('doc', 'hash', { b1: PART }, undefined, { b1: final })
    expect(bundle.bodies[0].sheet).toBeUndefined()
  })

  it('scales every length to millimetres, never K or an angle', () => {
    const sheet: BundleSheet = {
      flat: flat(),
      bend_table: sheetResult().flat!.bend_table,
      thickness: 2,
      k: 0.44,
    }
    const bundle = toPartBundle('doc', 'hash', { b1: PART }, undefined, { b1: sheetResult() })
    scaleBundleToMillimetres(bundle, 25.4)
    const scaled = bundle.bodies[0].sheet!
    expect(scaled.thickness).toBeCloseTo(2 * 25.4, 9)
    expect(scaled.k).toBe(0.44)
    expect(scaled.flat.area).toBeCloseTo(100 * 25.4 * 25.4, 6)
    expect(scaled.flat.bbox[1][0]).toBeCloseTo(10 * 25.4, 9)
    expect(scaled.flat.outer[0]).toMatchObject({ kind: 'line', a: [0, 0], b: [254, 0] })
    expect(scaled.flat.fixed_frame.trans[0]).toBeCloseTo(254, 9)
    const row = scaled.bend_table[0]
    expect(row.angle_deg).toBe(90)
    expect(row.k).toBe(0.44)
    expect(row.inner_radius).toBeCloseTo(2 * 25.4, 9)
    expect(row.ba).toBeCloseTo(3.016 * 25.4, 9)
    expect(row.bend_deduction).toBeCloseTo(25.4, 9)
    expect(row.outer_setback).toBeCloseTo(2 * 25.4, 9)
    // The source sheet is untouched: the scale returns a new payload.
    expect(sheet.flat.area).toBe(100)
    expect(scaleBundleSheet(sheet, 1)).not.toBe(sheet)
  })

  it('makes a pre-sheet cache record a miss', async () => {
    globalThis.indexedDB = new IDBFactory()
    resetBundleDbConnection()
    const old = {
      doc_id: 'doc', content_hash: 'hash', schema: BUNDLE_SCHEMA - 1, bodies: [], anchors: {},
    }
    await bundleCachePut(old)
    expect(await bundleCacheGet('doc', 'hash')).toBeUndefined()
    const current = { ...old, schema: BUNDLE_SCHEMA }
    await bundleCachePut(current)
    expect(await bundleCacheGet('doc', 'hash')).toBeDefined()
  })
})
