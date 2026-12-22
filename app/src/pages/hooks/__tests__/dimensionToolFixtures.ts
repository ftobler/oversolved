// Shared fixtures for the Dimension tool hook tests: a real drawing session
// with two views, stubbed anchor answers and a mounted hook.

import { vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import type { DrawingAnchorResult } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { featureById, featureLabel } from '@/drawing/viewModel'
import { useDimensionTool, type DimensionToolOptions } from '../useDimensionTool'

/** A session with a front view v1 and a top view v2 of one part. */
export function newSession(): DrawingSession {
  const opened = newDrawingSession('iso', { seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  session.execute({
    type: 'add_base_view', id: 'v1', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'front' }, at: [160, 180],
  })
  session.execute({
    type: 'add_base_view', id: 'v2', sheet: '@s1',
    source: { doc_id: 'part-1', kind: 'part' },
    orientation: { named: 'top' }, at: [340, 180],
  })
  return session
}

/** A line edge's midpoint pick (a point to the tool); overrides make it a
 *  whole line, a circle or anything else. */
export function lineResult(
  view: string,
  ref: string,
  point: [number, number],
  origin: [number, number] = [100, 100],
  overrides: Partial<DrawingAnchorResult> = {},
): DrawingAnchorResult {
  return {
    anchor: { ref, role: 'mid' },
    view,
    source: 'part-1',
    generation: 'g1',
    shape: 'line',
    point,
    origin,
    ...overrides,
  }
}

/** A whole line edge pick between two sheet points. */
export function wholeLine(
  view: string,
  ref: string,
  start: [number, number],
  end: [number, number],
): DrawingAnchorResult {
  return lineResult(view, ref, [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2], [100, 100], {
    anchor: { ref, role: 'whole' },
    span: [start, end],
  })
}

/** A face-on circle pick: its centre and sheet radius. */
export function circleResult(
  view: string,
  ref: string,
  centre: [number, number],
  radius: number,
): DrawingAnchorResult {
  return lineResult(view, ref, centre, [100, 100], {
    anchor: { ref, role: 'whole' },
    shape: 'circle',
    radius,
  })
}

export function mount(session: DrawingSession) {
  const seedAnchors = vi.fn()
  const closeEdit = vi.fn()
  const select = vi.fn()
  const beginEdit = vi.fn()
  const reject = vi.fn()
  const options: DimensionToolOptions = {
    session,
    doc: session.doc(),
    sheetId: 's1',
    seedAnchors,
    labelOf: id => {
      const doc = session.doc()
      const feature = featureById(doc, id)
      return feature ? featureLabel(doc, feature) : 'View'
    },
    closeEdit,
    select,
    beginEdit,
    reject,
  }
  const hook = renderHook((props: DimensionToolOptions) => useDimensionTool(props), {
    initialProps: options,
  })
  return { ...hook, options, seedAnchors, closeEdit, select, beginEdit, reject }
}
