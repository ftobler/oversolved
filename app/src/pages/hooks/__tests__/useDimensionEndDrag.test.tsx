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
function edgesOf(session: DrawingSession, view = 'v1', kind = 'e'): Edge[] {
  const svg = session.handle.render('interactive').find(group => group.key === `view:${view}`)!.svg
  return [...svg.matchAll(/<line\b[^>]*>/g)].flatMap(([tag]) => {
    const pick = new RegExp(`data-pick="(${kind}:[^"]+)"`).exec(tag)?.[1]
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
      // The left line meets the bottom one, and its middle means the line.
      ['angle', ({ session }) => ({
        kind: 'angle',
        a: anchorOn(session, sides(session).right, 'whole'), b: anchorOn(session, sides(session).bottom, 'whole'),
      }), ['point', 'line']],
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

  it('lands an angle\'s side on a line wherever the line is touched', () => {
    const on = setup()
    const { session } = on
    const { left, right, top, bottom } = sides(session)
    const points = dimension(on, {
      kind: 'angle', a: anchorOn(session, right, 'whole'), b: anchorOn(session, bottom, 'whole'),
    })
    const own = points.find(point => point.slot === 'a')!
    for (const at of [left.a, middle(left), left.b]) {
      expect(session.handle.anchorAt(left.pick, ...at)!.anchor.role).not.toBe('whole')
      const side = drag(on, own)
      side.over(left.pick, at)
      expect(side.result.current.anchorHover?.result.anchor.role).toBe('whole')
      side.end()
      expect(def(session).a).toEqual(anchorOn(session, left, 'whole'))
      expect(row(session)).toMatchObject({ status: 'ok', kind: 'angle' })
      session.handle.undo()
    }
    // The top runs along the other side: no angle, wherever it is touched.
    for (const at of [top.a, middle(top)]) {
      const side = drag(on, own)
      side.over(top.pick, at)
      expect(side.result.current.anchorHover).toBeNull()
      side.end()
      expect(def(session).a).toEqual(anchorOn(session, right, 'whole'))
    }
  })

  describe('on the cut edges of a section', () => {
    /** The two walls of the cut bore, the lower one first, and the edge the cut
     *  leaves across them. */
    function cutBore() {
      const on = setup('box-hole-section')
      const cut = edgesOf(on.session, 'v1', 's')
      const face = cut.find(edge => cut.filter(({ pick }) => pick === edge.pick).length === 2 && !vertical(edge))!
      const walls = cut.filter(({ pick }) => pick === face.pick).sort((p, q) => p.a[1] - q.a[1])
      const roleOf = (edge: Edge, at: P) => on.session.handle.anchorAt(edge.pick, ...at)!.anchor
      // A quarter along, neither an end nor the middle is within reach.
      const quarter = ({ a, b }: Edge): P => [a[0] + (b[0] - a[0]) * 0.25, a[1]]
      return { on, low: walls[0]!, high: walls[1]!, across: cut.find(vertical)!, roleOf, quarter }
    }

    it('turns the length of one into a distance that keeps its other end', () => {
      const { on, low, high, roleOf, quarter } = cutBore()
      const { session } = on
      const points = dimension(on, { kind: 'aligned', a: roleOf(low, quarter(low)) })
      expect(points.map(point => point.keeps?.role)).toEqual([
        { section_edge: { extreme: 'y_min', at: 'end' } }, { section_edge: { extreme: 'y_min', at: 'start' } },
      ])
      const [own] = points
      // Its own end is where it already is.
      const back = drag(on, own!)
      back.over(low.pick, own!.at)
      expect(back.result.current.anchorHover).toBeNull()
      back.end()
      const side = drag(on, own!)
      side.over(high.pick, quarter(high))
      side.end()
      expect(def(session)).toMatchObject({ a: roleOf(high, quarter(high)), b: own!.keeps })
      expect(row(session)).toMatchObject({ status: 'ok', value: 8 })
    })

    it('lands an angle\'s side on the whole edge wherever it is touched', () => {
      const { on, low, high, across, roleOf, quarter } = cutBore()
      const { session } = on
      const whole: Anchor = { ...roleOf(high, quarter(high)) }
      const line: Anchor = { ...roleOf(across, across.a) }
      if (typeof line.role !== 'object' || !('section_edge' in line.role)) throw new Error('a cut edge')
      const { at: _end, ...edge } = line.role.section_edge
      const points = dimension(on, {
        kind: 'angle', a: roleOf(low, quarter(low)), b: { ...line, role: { section_edge: edge } },
      })
      for (const at of [high.a, middle(high), high.b]) {
        const side = drag(on, points.find(point => point.slot === 'a')!)
        side.over(high.pick, at)
        side.end()
        expect(def(session).a).toEqual(whole)
        expect(row(session)).toMatchObject({ status: 'ok', kind: 'angle' })
        session.handle.undo()
      }
    })
  })

  it('holds the wedge of the new line once an angle\'s side is on it', () => {
    // Flat in the isometric view the plate's edges lie at 30, 90 and 150
    // degrees, so a new side leans well away from the old one.
    const on = setup('box-hole-iso', 'iso')
    const { session } = on
    const slope = ({ a, b }: Edge) => (Math.round(Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI) + 180) % 180
    const at = (degrees: number) => edgesOf(session).find(edge => slope(edge) === degrees)!
    const [low, upright, high] = [at(30), at(90), at(150)]
    dimension(on, {
      kind: 'angle', a: anchorOn(session, low, 'whole'), b: anchorOn(session, upright, 'whole'),
    })
    session.execute({ type: 'set_dimension_field', target: '@d1', field: 'space', value: '2d' })
    session.execute({
      type: 'set_dimension_field', target: '@d1', field: 'rays', value: session.handle.angleRays('d1'),
    })
    const before = def(session)
    const undo = session.history().undo.length
    const side = drag(on, session.handle.grabShapes('d1')!.points.find(point => point.slot === 'b')!)
    side.over(high.pick, middle(high))
    side.over(null)
    expect(def(session)).toEqual(before)
    side.over(high.pick, middle(high))
    side.end()

    const { rays } = def(session)
    expect(rays![1]).not.toEqual(before.rays![1])
    // Through JSON, which has no negative zero.
    expect(JSON.stringify(rays)).toBe(JSON.stringify(session.handle.angleRays('d1')))
    expect(session.history().undo).toHaveLength(undo + 1)
    const value = row(session).value
    for (const to of [[40, 0], [0, 40], [-40, 0], [0, -40]]) {
      session.execute({ type: 'move_dimension_text', target: '@d1', to })
      expect(row(session).value).toBe(value)
    }
  })

  it('takes a radius dropped near a small circle\'s centre as the circle', () => {
    const on = setup('revolve-cone-top', 'top')
    const { session } = on
    const [small, large] = circlesOf(session)
    const [point] = dimension(on, { kind: 'radius', a: session.handle.anchorAt(large!.pick, ...large!.at)!.anchor })
    const before = row(session).value!
    // Drawn small enough, every spot of the circle reads as its centre.
    const value: [number, number] = [1, Math.ceil(small!.radius)]
    expect(session.execute({ type: 'set_view_field', target: '@v1', field: 'scale', value }).ok).toBe(true)
    const [tiny] = circlesOf(session)
    expect(session.handle.anchorAt(tiny!.pick, ...tiny!.at)!.anchor.role).toBe('center')
    const side = drag(on, point!)
    side.over(tiny!.pick, tiny!.at)
    side.end()
    expect(def(session).a.role).toBe('whole')
    expect(row(session).status).toBe('ok')
    expect(row(session).value).toBeCloseTo(before * small!.radius / large!.radius, 6)
  })

  it('re-picks one of two outlines a diameter runs across, and only another outline', () => {
    const on = setup('cylinder-front')
    const { session } = on
    const svg = session.handle.render('interactive').find(group => group.key === 'view:v1')!.svg
    const outlines = [...svg.matchAll(/<line\b[^>]*data-pick="(o:[^"]+)"[^>]*>/g)].flatMap(([tag, pick]) => {
      const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map(key => Number(new RegExp(` ${key}="([^"]*)"`).exec(tag)?.[1]))
      const at: P = [(x1! + x2!) / 2, (y1! + y2!) / 2]
      const answer = session.handle.anchorAt(pick!, ...at)
      return answer === null ? [] : [{ pick: pick!, at, anchor: answer.anchor }]
    })
    expect(outlines).toHaveLength(2)
    const [first, second] = outlines
    const points = dimension(on, { kind: 'diameter', a: first!.anchor, b: second!.anchor })
    const before = def(session)
    expect(points.map(point => point.slot).sort()).toEqual(['a', 'b'])
    const own = points.find(point => point.slot === 'a')!
    const targets: Array<[string, P]> = [
      // Its own outline, the one the other side is on, and an end edge.
      [first!.pick, first!.at], [second!.pick, second!.at],
      ...edgesOf(session).map(edge => [edge.pick, middle(edge)] as [string, P]),
    ]
    for (const [pick, at] of targets) {
      const side = drag(on, own)
      side.over(pick, at)
      expect(side.result.current.anchorHover).toBeNull()
      side.end()
      expect(def(session)).toEqual(before)
    }
    // Once the own side is lost, its outline repairs it.
    expect(session.execute({
      type: 'reattach_anchor', target: '@d1', which: 'a', anchor: { ...first!.anchor, ref: 'gone' },
    }).ok).toBe(true)
    on.answer('gone', false)
    expect(row(session).lost).toBe(true)
    const repair = drag(on, session.handle.grabShapes('d1')!.points.find(point => point.slot === 'a')!)
    repair.over(first!.pick, first!.at)
    expect(repair.result.current.anchorHover?.pick).toBe(first!.pick)
    repair.end()
    expect(def(session)).toEqual(before)
    expect(row(session)).toMatchObject({ status: 'ok', kind: 'diameter' })
  })

  it('lands on a centre mark without asking for its reference again', () => {
    const on = setup()
    const { session, seedAnchors } = on
    const { pick, at } = hole(session)
    const anchor = session.handle.anchorAt(pick, ...at)!.centre_mark!
    seedAnchors('v1', anchor)
    expect(session.execute({ type: 'add_centre_mark', id: 'm1', view: '@v1', anchor }).ok).toBe(true)
    const points = width(on)
    seedAnchors.mockClear()
    const side = drag(on, points.find(point => point.slot === 'a')!)
    side.over('m:m1', at)
    expect(side.result.current.anchorHover?.pick).toBe('m:m1')
    side.end()
    expect(def(session).a).toEqual({ ...anchor, role: 'center' })
    expect(row(session).status).toBe('ok')
    expect(seedAnchors).not.toHaveBeenCalled()
  })

  it('repairs the one lost side and leaves the good one alone', () => {
    const on = setup()
    const { session, answer } = on
    const { left, right } = sides(session)
    dimension(on, {
      kind: 'linear', along: 'view_x', a: anchorOn(session, left, 'mid'), b: anchorOn(session, right, 'mid'),
    })
    const before = def(session)
    answer(before.a.ref, false)
    expect(row(session)).toMatchObject({ status: 'error', lost: true })
    const own = session.handle.grabShapes('d1')!.points.find(point => point.slot === 'a')!
    const { pick, at } = hole(session)
    const side = drag(on, own)
    side.over(pick, at)
    expect(side.result.current.anchorHover?.pick).toBe(pick)
    side.end()
    expect(row(session).status).toBe('ok')
    expect(row(session).value).toBeGreaterThan(0)
    expect(def(session).b).toEqual(before.b)
    expect(session.history().undo.at(-1)).toBe('move dimension side')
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
