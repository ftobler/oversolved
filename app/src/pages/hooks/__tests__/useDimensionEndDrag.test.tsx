// @vitest-environment jsdom
// Dragging one side of a dimension over the real engine: what each kind lands
// on, what it shows on the way, and that everything else springs back without a
// trace. The plate is a box with one hole, seen from the front.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { installDrawingWasm, type DrawingGrabPoint } from '@/drawing/engine'
import { newDrawingSession, type DrawingSession } from '@/drawing/session'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import type { AlongInput, Anchor, AnchorRole, DimensionDef } from '@/types/generated/drawing'
import { useDimensionEndDrag } from '../useDimensionEndDrag'

type P = [number, number]

const wasm = loadDocWasmNode()
const fixture = (name: string) =>
  new Uint8Array(readFileSync(resolve(process.cwd(), `../drawing-core/tests/fixtures/${name}.dvp`)))

interface Edge { pick: string; a: P; b: P }

/** A drawing of one part in two views, and a way to answer its references. */
function setup(name = 'box-hole-front', named = 'front') {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const { session } = opened
  for (const [id, at] of [['v1', [120, 180]], ['v2', [300, 180]]] as const) {
    session.execute({
      type: 'add_base_view', id, sheet: '@s1',
      source: { doc_id: 'part-1', kind: 'part' },
      orientation: { named }, at,
    })
  }
  for (const request of session.handle.projectionRequests()) {
    const result = session.handle.setProjection(request.key, 'g1', fixture(name))
    if (!result.ok) throw new Error(result.message)
  }
  const answers = new Map<string, boolean>()
  const answer = (ref: string, found: boolean) => {
    answers.set(ref, found)
    session.handle.setResolutions('part-1', 'g1', [...answers].map(([query, ok]) => (
      ok ? { query, status: 'resolved' as const, minted: query } : { query, status: 'unresolved' as const }
    )))
  }
  const seedAnchors = vi.fn((_view: string, anchor: Anchor) => answer(anchor.ref, true))
  return { session, answer, seedAnchors }
}

/** Every straight line of a view, on the sheet. */
function edgesOf(session: DrawingSession, view = 'v1'): Edge[] {
  const svg = session.handle.render('interactive').find(group => group.key === `view:${view}`)!.svg
  return [...svg.matchAll(/<line\b[^>]*>/g)].flatMap(([tag]) => {
    const pick = /data-pick="(e:[^"]+)"/.exec(tag)?.[1]
    const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map(key => Number(new RegExp(` ${key}="([^"]*)"`).exec(tag)?.[1]))
    return pick === undefined ? [] : [{ pick, a: [x1!, y1!] as P, b: [x2!, y2!] as P }]
  })
}

const vertical = ({ a, b }: Edge) => Math.abs(a[0] - b[0]) < 1e-6
const middle = ({ a, b }: Edge): P => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]

/** The four sides of the plate's outline. */
function sides(session: DrawingSession, view = 'v1') {
  const edges = edgesOf(session, view)
  const xs = edges.filter(vertical).sort((p, q) => p.a[0] - q.a[0])
  const ys = edges.filter(edge => !vertical(edge)).sort((p, q) => p.a[1] - q.a[1])
  return { left: xs[0]!, right: xs.at(-1)!, bottom: ys[0]!, top: ys.at(-1)! }
}

/** A view's full circles, the smallest first, each with a sheet point on it. */
function circlesOf(session: DrawingSession, view = 'v1'): Array<{ pick: string; at: P; radius: number }> {
  const svg = session.handle.render('interactive').find(group => group.key === `view:${view}`)!.svg
  return [...svg.matchAll(/<circle\b[^>]*>/g)].flatMap(([tag]) => {
    const pick = /data-pick="(e:[^"]+)"/.exec(tag)?.[1]
    const [cx, cy, r] = ['cx', 'cy', 'r'].map(key => Number(new RegExp(` ${key}="([^"]*)"`).exec(tag)?.[1]))
    return pick === undefined ? [] : [{ pick, at: [cx! + r!, cy!] as P, radius: r! }]
  }).sort((p, q) => p.radius - q.radius)
}

const hole = (session: DrawingSession, view = 'v1') => circlesOf(session, view)[0]!

/** The end of an edge at a corner of the plate, as the tool would pick it. */
function anchorOn(session: DrawingSession, edge: Edge, role: AnchorRole): Anchor {
  const whole = session.handle.anchorAt(edge.pick, ...middle(edge))
  if (whole === null) throw new Error('the edge takes an anchor')
  return { ...whole.anchor, role }
}

type Setup = ReturnType<typeof setup>

type NewDimension = Pick<DimensionDef, 'kind' | 'a' | 'b'> & { along?: AlongInput }

function dimension({ session, seedAnchors }: Setup, def: NewDimension) {
  for (const anchor of [def.a, def.b]) if (anchor !== undefined) seedAnchors('v1', anchor)
  const added = session.execute({ type: 'add_dimension', id: 'd1', view: '@v1', text_at: [5, -30], ...def })
  if (!added.ok) throw new Error(added.message)
  seedAnchors.mockClear()
  return session.handle.grabShapes('d1')!.points
}

const def = (session: DrawingSession): DimensionDef => {
  const feature = session.doc().features.find(candidate => candidate.id === 'd1')
  if (feature?.kind !== 'dimension') throw new Error('no dimension')
  return feature.dimension
}
const row = (session: DrawingSession) => session.handle.dimensions().find(candidate => candidate.id === 'd1')!
const drawn = (session: DrawingSession) =>
  session.handle.render('interactive').find(group => group.key === 'dimensions:v1')!.svg

function drag({ session, seedAnchors }: Setup, point: DrawingGrabPoint) {
  const options = {
    session, doc: session.doc(), seedAnchors, closeEdit: vi.fn(), select: vi.fn(), reject: vi.fn(),
  }
  const { result } = renderHook(() => useDimensionEndDrag(options))
  act(() => result.current.onDragStart('d1', point))
  return {
    options,
    result,
    over: (pick: string | null, at: P = [0, 0]) => act(() => result.current.onDragMove(pick, at)),
    end: (moved = true) => act(() => result.current.onDragEnd(moved)),
  }
}

/** A linear width between the ends of the bottom edge, with its own text and
 *  decimals. */
function width(on: Setup) {
  const { bottom } = sides(on.session)
  dimension(on, {
    kind: 'linear',
    along: 'view_x',
    a: anchorOn(on.session, bottom, 'start'),
    b: anchorOn(on.session, bottom, 'end'),
  })
  for (const [field, value] of [['text', '<> H7'], ['precision', 3]]) {
    expect(on.session.execute({ type: 'set_dimension_field', target: '@d1', field, value }).ok).toBe(true)
  }
  return on.session.handle.grabShapes('d1')!.points
}

describe('useDimensionEndDrag', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it('shows the new value over a circle and re-picks that side alone in one undo step', () => {
    const on = setup()
    const { session } = on
    const points = width(on)
    const before = { def: def(session), value: row(session).value!, undo: session.history().undo.length }
    const { pick, at } = hole(session)
    const side = drag(on, points.find(point => point.slot === 'a')!)
    expect(side.options.select).toHaveBeenCalledWith('d1')
    expect(side.options.closeEdit).toHaveBeenCalledWith(true)
    expect(side.result.current.ownPicks).toEqual(['d:d1'])

    side.over(pick, at)
    expect(side.result.current.anchorHover?.pick).toBe(pick)
    expect(row(session).status).toBe('ok')
    const value = row(session).value!
    expect(value).not.toBeCloseTo(before.value, 6)
    expect(session.history().undo).toHaveLength(before.undo)

    side.end()
    expect(side.result.current.anchorHover).toBeNull()
    expect(side.result.current.ownPicks).toEqual([])
    expect(session.history().undo).toHaveLength(before.undo + 1)
    expect(session.history().undo.at(-1)).toBe('move dimension side')
    const { a, ...rest } = def(session)
    const { a: first, ...kept } = before.def
    expect(rest).toEqual(kept)
    expect(a).not.toEqual(first)
    expect(row(session).value).toBe(value)
    expect(session.handle.undo()).toBe(true)
    expect(def(session)).toEqual(before.def)
  })

  it('springs back from a usable element to empty paper, another view and Escape', () => {
    const on = setup()
    const { session } = on
    const [point] = width(on)
    const before = { hash: session.handle.hash(), undo: session.history().undo.length, svg: drawn(session) }
    const { pick, at } = hole(session)
    const other = hole(session, 'v2')
    const leaving: Array<[string | null, P, boolean]> = [[null, [5, 5], true], [other.pick, other.at, true], [pick, at, false]]
    for (const [to, there, moved] of leaving) {
      const side = drag(on, point!)
      side.over(pick, at)
      expect(drawn(session)).not.toBe(before.svg)
      side.over(to, there)
      if (moved) {
        expect(drawn(session)).toBe(before.svg)
        expect(side.result.current.anchorHover).toBeNull()
      }
      side.end(moved)
      expect(session.handle.hash()).toBe(before.hash)
      expect(session.history().undo).toHaveLength(before.undo)
      expect(session.inPreview()).toBe(false)
      expect(drawn(session)).toBe(before.svg)
      expect(side.options.reject).not.toHaveBeenCalled()
    }
  })

  it('writes nothing on the same place, though another edge ends there', () => {
    const on = setup()
    const { session } = on
    const points = width(on)
    const { bottom, left, right } = sides(session)
    const start = def(session).a
    const own = points.find(point => point.slot === 'a')!
    const corner = Math.hypot(own.at[0] - bottom.a[0], own.at[1] - bottom.a[1])
      < Math.hypot(own.at[0] - bottom.b[0], own.at[1] - bottom.b[1]) ? bottom.a : bottom.b
    const neighbour = [left, right].find(edge => Math.abs(edge.a[0] - corner[0]) < 1e-6)!
    for (const edge of [bottom, neighbour]) {
      const side = drag(on, own)
      side.over(edge.pick, corner)
      expect(side.result.current.anchorHover).toBeNull()
      side.end()
      expect(def(session).a).toEqual(start)
    }
    // Nor can both sides be one point.
    const side = drag(on, own)
    side.over(bottom.pick, corner === bottom.a ? bottom.b : bottom.a)
    expect(side.result.current.anchorHover).toBeNull()
    side.end()
    expect(def(session).a).toEqual(start)
  })

  it('takes for each kind only what that kind measures', () => {
    // The left line meets the top one, so an aligned dimension to the top takes
    // its middle but not the line itself; to the right line it takes the line.
    const cases: Array<[string, (on: Setup) => NewDimension, string[]]> = [
      ['linear', ({ session }) => ({
        kind: 'linear', along: 'view_x',
        a: anchorOn(session, sides(session).top, 'mid'), b: anchorOn(session, sides(session).right, 'mid'),
      }), ['hole', 'point']],
      ['aligned to the top', ({ session }) => ({
        kind: 'aligned',
        a: anchorOn(session, sides(session).bottom, 'whole'), b: anchorOn(session, sides(session).top, 'whole'),
      }), ['hole', 'point']],
      ['aligned to the right', ({ session }) => ({
        kind: 'aligned',
        a: anchorOn(session, sides(session).top, 'mid'), b: anchorOn(session, sides(session).right, 'whole'),
      }), ['hole', 'point', 'line']],
      // A quarter up the left line is that line, which meets the bottom one.
      ['angle', ({ session }) => ({
        kind: 'angle',
        a: anchorOn(session, sides(session).right, 'whole'), b: anchorOn(session, sides(session).bottom, 'whole'),
      }), ['line']],
      ['angle beside a parallel', ({ session }) => ({
        kind: 'angle',
        a: anchorOn(session, sides(session).bottom, 'whole'), b: anchorOn(session, sides(session).right, 'whole'),
      }), []],
      ['radius', ({ session }) => {
        const { pick, at } = hole(session)
        return { kind: 'radius', a: session.handle.anchorAt(pick, ...at)!.anchor }
      }, []],
    ]
    for (const [name, make, usable] of cases) {
      const on = setup()
      const { session } = on
      const points = dimension(on, make(on))
      const kind = def(session).kind
      const own = points.find(point => point.slot === 'a')!
      const { left } = sides(session)
      const circle = hole(session)
      const places: Record<string, [string, P]> = {
        hole: [circle.pick, circle.at],
        point: [left.pick, middle(left)],
        line: [left.pick, [left.a[0], left.a[1] + (left.b[1] - left.a[1]) * 0.25]],
      }
      for (const [place, [pick, at]] of Object.entries(places)) {
        const side = drag(on, own)
        side.over(pick, at)
        expect(side.result.current.anchorHover !== null, `${name} on ${place}`).toBe(usable.includes(place))
        expect(row(session).status).toBe('ok')
        expect(def(session).kind).toBe(kind)
        side.end(false)
      }
    }
  })

  it.each(['radius', 'diameter'] as const)('re-picks the circle of a %s, and a linear diameter from either side', kind => {
    // A cone from above: two circles about one centre.
    const on = setup('revolve-cone-top', 'top')
    const { session } = on
    const [small, large] = circlesOf(session)
    const def0 = { kind, a: session.handle.anchorAt(large!.pick, ...large!.at)!.anchor }
    const points = dimension(on, kind === 'diameter' ? { ...def0, along: 'view_x' } : def0)
    expect(points.map(point => point.slot)).toEqual(kind === 'diameter' ? ['a', 'a'] : ['a'])
    const { along } = def(session)
    const before = row(session).value!
    for (const point of points) {
      const side = drag(on, point)
      side.over(small!.pick, small!.at)
      side.end()
      expect(row(session)).toMatchObject({ status: 'ok', kind })
      expect(row(session).value).toBeCloseTo(before * small!.radius / large!.radius, 6)
      expect(def(session).along).toEqual(along)
      session.handle.undo()
    }
  })

  it('turns one line\'s length into a distance that keeps the other end', () => {
    const on = setup()
    const { session } = on
    const { bottom } = sides(session)
    const points = dimension(on, { kind: 'aligned', a: anchorOn(session, bottom, 'whole') })
    expect(points.map(point => point.slot)).toEqual(['a', 'b'])
    const { pick, at } = hole(session)
    for (const [slot, kept] of [['a', 'end'], ['b', 'start']] as const) {
      const undo = session.history().undo.length
      const side = drag(on, points.find(point => point.slot === slot)!)
      side.over(pick, at)
      side.end()
      const now = def(session)
      expect(now.kind).toBe('aligned')
      expect((slot === 'a' ? now.b : now.a)).toEqual(anchorOn(session, bottom, kept))
      expect(row(session).status).toBe('ok')
      expect(session.history().undo).toHaveLength(undo + 1)
      session.handle.undo()
      expect(def(session).b).toBeUndefined()
    }
  })

  it('repairs a dimension with two lost sides one drag at a time', () => {
    const on = setup()
    const { session, answer } = on
    width(on)
    const { left, right } = sides(session)
    answer(def(session).a.ref, false)
    expect(row(session)).toMatchObject({ status: 'error', lost: true })
    const last = drawn(session)
    const undo = session.history().undo.length

    const first = drag(on, session.handle.grabShapes('d1')!.points.find(point => point.slot === 'a')!)
    first.over(left.pick, middle(left))
    expect(first.result.current.anchorHover?.pick).toBe(left.pick)
    first.end()
    expect(row(session)).toMatchObject({ status: 'error', lost: true })
    expect(drawn(session)).toBe(last)

    const second = drag(on, session.handle.grabShapes('d1')!.points.find(point => point.slot === 'b')!)
    second.over(right.pick, middle(right))
    second.end()
    expect(row(session).status).toBe('ok')
    expect(row(session).value).toBeCloseTo(Math.abs(right.a[0] - left.a[0]), 6)
    expect(session.history().undo).toHaveLength(undo + 2)
  })
})
