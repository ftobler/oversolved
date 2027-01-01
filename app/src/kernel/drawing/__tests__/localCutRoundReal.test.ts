// @vitest-environment node
//
// Local cuts of round parts against real OCC. A round face has a seam, and the
// boolean splits it there and in other places the part knows nothing of: the
// outline outside the border must stay, and no line may appear that is none.

import { afterEach, beforeAll, expect, it } from 'vitest'
import { describeReal } from '@/testing/realKernel'
import { yieldToEventLoop } from '@/testing/yieldToEventLoop'
import { decodeDvp } from '../dvpCodec'
import { projectViews } from '../projectViews'
import { HLR_VISIBLE, type ViewFrame } from '../types'
import {
  FRAMES,
  axisSketch,
  cutSpheresSpec,
  halfCircleProfile,
  installProjectionKernel,
  oc,
  revolve,
  solveBytes,
  triangleProfile,
} from './projectTestUtils'
import { cutIn, distanceTo, front, isBreak, openAt, pointsOf, polygon, project, rect, type P, type Picture } from './localCutTestUtils'

const SPHERE = { features: [halfCircleProfile('skp'), axisSketch('skax'), revolve('skp', 'skax', 'rv1')] }
const CONE = { features: [triangleProfile('skp'), axisSketch('skax'), revolve('skp', 'skax', 'rv1')] }

const thick = ({ view }: Picture) => view.segments.filter(one => !isBreak(one) && (one.cls & HLR_VISIBLE) !== 0)

/** Whether a point is outside the rectangle and clear of its line. */
const outside = ([x, y]: P, [x0, y0]: P, [x1, y1]: P) => x < x0 - 0.05 || x > x1 + 0.05 || y < y0 - 0.05 || y > y1 + 0.05

/** Outside the border the thick lines are those of the uncut view: none is
 *  missing and none is new. */
function expectSameOutside(cut: Picture, whole: Picture, from: P, to: P): void {
  const course = (picture: Picture) => thick(picture)
    .flatMap(({ curve, params }) => pointsOf(curve, params, 60)).filter(point => outside(point, from, to))
  for (const point of course(whole)) {
    expect(distanceTo(thick(cut), point), `line lost at ${point}`).toBeLessThan(0.02)
  }
  for (const point of course(cut)) {
    expect(distanceTo(thick(whole), point), `new line at ${point}`).toBeLessThan(0.02)
  }
}


describeReal('a local cut of a round part', { deps: { oc, solver: solveBytes } }, () => {
  beforeAll(() => installProjectionKernel())
  afterEach(() => yieldToEventLoop())

  it('keeps the arc of a sphere the border splits at its seam', async () => {
    const whole = await front(SPHERE)
    await yieldToEventLoop()
    const cut = await front(SPHERE, openAt(0, rect([-3, -6], [6, 6])))
    expect(cut.notes).toEqual([])
    expect(distanceTo(thick(cut), [-5, 0])).toBeLessThan(1e-3)
    expectSameOutside(cut, whole, [-3, -6], [6, 6])
  }, 60_000)

  it('keeps the slanted outline of a cone below the border', async () => {
    const [from, to]: [P, P] = [[-2.199, -0.122], [2.105, 3.308]]
    const whole = await front(CONE)
    await yieldToEventLoop()
    const cut = await front(CONE, openAt(0, rect(from, to)))
    expect(cut.notes).toEqual([])
    expect(distanceTo(thick(cut), [2.55, 0.9])).toBeLessThan(1e-3)
    expectSameOutside(cut, whole, from, to)
  }, 60_000)

  it.each([-2, -5, -1, 0, 3])('draws no split the boolean leaves in a sphere, depth %d', async (depth) => {
    const [from, to]: [P, P] = [[-5, -3.333], [15, 1.667]]
    const whole = await front(cutSpheresSpec())
    await yieldToEventLoop()
    const cut = await front(cutSpheresSpec(), openAt(depth, rect(from, to)))
    expect(cut.notes).toEqual([])
    expectSameOutside(cut, whole, from, to)
  }, 60_000)

  it('keeps the outline of a sphere cut to its back from every side', async () => {
    for (const frame of [FRAMES.front, FRAMES.right, FRAMES.top]) {
      const whole = await project(SPHERE, frame, [])
      for (const depth of [-5, -4, -1, 0, 2]) {
        await yieldToEventLoop()
        const [from, to]: [P, P] = [[-2.5, -2.2], [6, 3.1]]
        const cut = await project(SPHERE, frame, [cutIn(frame, depth, rect(from, to))])
        expect(cut.notes, `depth ${depth}`).toEqual([])
        expectSameOutside(cut, whole, from, to)
      }
    }
  }, 120_000)

  it('cuts a jagged concave border on a round part with straight break lines', async () => {
    const points: P[] = [[-3, -3], [3, -3], [3, 0], [0, 1], [-2, 2], [-3, 2]]
    const cut = await front(SPHERE, openAt(0, polygon(points)))
    expect(cut.notes).toEqual([])
    const lines = cut.view.segments.filter(isBreak)
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) expect(line.curve).toBe(0)
    expect(cut.view.regions?.length ?? 0).toBeGreaterThan(0)
  }, 60_000)

  it('cuts the jagged border over the pole that the smooth one failed on', async () => {
    // The smooth border over the pole failed in the boolean; with straight
    // sides the same corners cut cleanly.
    const border = polygon([
      [3.957, 2.131], [1.007, 4.859], [-1, 7.507], [-5.411, 7.769], [-6.034, 3.901],
      [-6.508, 2.03], [-4.006, 0.232], [-0.941, -0.525], [2.217, 0.316],
    ])
    const whole = await project(SPHERE, FRAMES.right, [])
    await yieldToEventLoop()
    const cut = await project(SPHERE, FRAMES.right, [cutIn(FRAMES.right, 0, border)])
    expect(cut.notes).toEqual([])
    const lines = cut.view.segments.filter(isBreak)
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) expect(line.curve).toBe(0)

    // Told to leave the sphere whole, the same border passes it by, and the
    // view's other cut is still made.
    await yieldToEventLoop()
    const second = cutIn(FRAMES.right, 0, rect([-6, -1], [1, 6]))
    const alone = await project(SPHERE, FRAMES.right, [second])
    const listed = [whole.view.bodies[0].id]
    const both = await project(SPHERE, FRAMES.right, [cutIn(FRAMES.right, 0, border, listed), second])
    expect(both.notes).toEqual([])
    expect(both.view.segments.filter(isBreak)).toEqual(alone.view.segments.filter(isBreak))
    // The other views of the same job read the same sphere.
    await yieldToEventLoop()
    const next: ViewFrame = { ...FRAMES.right, cuts: [cutIn(FRAMES.right, 0, rect([-6, -1], [1, 6]))] }
    const first: ViewFrame = { ...FRAMES.right, cuts: [cutIn(FRAMES.right, 0, border)] }
    const job = await projectViews(SPHERE, undefined, [first, FRAMES.right, next], [], 1)
    const views = job!.projections.map(bytes => decodeDvp(bytes!))
    expect(job!.notes).toEqual([])
    expect(views[1].segments).toEqual(whole.view.segments)
    expect(views[2].segments.some(isBreak)).toBe(true)
  }, 60_000)
})
