// Which drawn line the pointer means when several lie within its reach. The hit
// layer gives every line a wide stroke, so close lines cover each other and the
// browser's answer is only the one drawn last.

type Point = readonly [number, number]

/** What the search needs of an SVG shape. */
export type LengthCurve = Pick<SVGGeometryElement, 'getTotalLength'> & {
  getPointAtLength(distance: number): { x: number; y: number }
}

/** Two lines this close (sheet millimetres) are one place. */
const SAME_PLACE = 1e-4

const STEPS = 64
const HALVINGS = 32

function distanceToSegment(a: Point, b: Point, at: Point): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]]
  const square = dx * dx + dy * dy
  const along = square > 0 ? ((at[0] - a[0]) * dx + (at[1] - a[1]) * dy) / square : 0
  const t = Math.min(Math.max(along, 0), 1)
  return Math.hypot(a[0] + t * dx - at[0], a[1] + t * dy - at[1])
}

/** The corners of a polyline or a polygon, which may fold more often than any
 *  sampling along its length finds; null for every other shape. */
function cornersOf(curve: LengthCurve): Point[] | null {
  const { tagName, getAttribute } = curve as Partial<Element>
  if ((tagName !== 'polyline' && tagName !== 'polygon') || getAttribute === undefined) return null
  const numbers = (getAttribute.call(curve, 'points') ?? '').trim().split(/[\s,]+/).map(Number)
  const corners: Point[] = []
  for (let i = 0; i + 1 < numbers.length; i += 2) corners.push([numbers[i]!, numbers[i + 1]!])
  if (tagName === 'polygon' && corners.length > 0) corners.push(corners[0]!)
  return corners.length > 0 ? corners : null
}

/** The distance from `at` to the nearest place on a curve, both in the curve's
 *  own coordinates. */
export function distanceToCurve(curve: LengthCurve, at: Point): number {
  const corners = cornersOf(curve)
  if (corners !== null) {
    return corners.reduce(
      (nearest, corner, i) => Math.min(nearest, distanceToSegment(corners[Math.max(i - 1, 0)]!, corner, at)),
      Infinity,
    )
  }
  // The writer's other shapes are lines, circles and single arcs, which the
  // samples follow closely enough to close in on the nearest one.
  const length = curve.getTotalLength()
  const distance = (along: number): number => {
    const point = curve.getPointAtLength(along)
    return Math.hypot(point.x - at[0], point.y - at[1])
  }
  if (!(length > 0)) return distance(0)
  let best = 0
  let nearest = Infinity
  for (let step = 0; step <= STEPS; step++) {
    const found = distance((length * step) / STEPS)
    if (found < nearest) {
      nearest = found
      best = step
    }
  }
  const closeIn = (from: number, to: number): number => {
    let low = (length * from) / STEPS
    let high = (length * to) / STEPS
    for (let i = 0; i < HALVINGS; i++) {
      const third = (high - low) / 3
      if (distance(low + third) <= distance(high - third)) high -= third
      else low += third
    }
    return distance((low + high) / 2)
  }
  // A closed curve starts and ends at one point, so the nearest place may lie on
  // either side of it.
  if (best === 0 || best === STEPS) return Math.min(nearest, closeIn(0, 1), closeIn(STEPS - 1, STEPS))
  return Math.min(nearest, closeIn(best - 1, best + 1))
}

function isCurve(element: Element): element is Element & LengthCurve {
  return typeof (element as Partial<LengthCurve>).getPointAtLength === 'function'
}

/** One drawn line under the pointer and the pick it carries. */
export interface PickedLine {
  pick: string
  element: Element
}

/**
 * The pick whose line is nearest to `at`, of a stack listed from the top down;
 * null when there is none. Lines on one place go to the upper one, but a thread
 * line yields to the model's: a through thread ends on the exit edge, and that
 * edge must stay reachable.
 */
export function nearestPick(stack: readonly PickedLine[], at: Point): string | null {
  if (new Set(stack.map(line => line.pick)).size <= 1) return stack[0]?.pick ?? null
  const isThread = (line: PickedLine): boolean => line.pick.startsWith('h:')
  let found: string | null = null
  let nearest = Infinity
  for (const { pick, element } of [...stack.filter(line => !isThread(line)), ...stack.filter(isThread)]) {
    if (!isCurve(element)) continue
    const distance = distanceToCurve(element, at)
    if (distance < nearest - SAME_PLACE) {
      nearest = distance
      found = pick
    }
  }
  return found
}
