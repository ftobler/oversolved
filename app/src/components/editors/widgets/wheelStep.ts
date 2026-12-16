/** The commit-shaped plain-number test. Deliberately the SAME regex
 *  ExpressionInput commits with, so anything this module steps is guaranteed
 *  to travel ExpressionInput's plain-number branch on the way out. */
export const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/

/** `text` stepped by exactly `dir`, or null when `text` is not a plain
 *  number (empty, an expression, a half-typed "1."). The step is the constant
 *  1; it never scales with the field's magnitude, decimals, `min`, or the
 *  wheel's `deltaY`. The result keeps the fraction digits the text had, so
 *  binary float noise (`6.3 + 1 === 7.300000000000001`) never reaches the
 *  draft or the commit. */
export function stepPlainNumber(text: string, dir: 1 | -1): number | null {
  const t = text.trim()
  const match = t.match(PLAIN_NUMBER)
  if (!match) return null
  // The step adds no decimals of its own, so the text's own count is exact.
  // toFixed caps at 100 fraction digits and a JS number cannot keep more.
  const decimals = Math.min(match[1] ? match[1].length - 1 : 0, 100)
  const next = Number((parseFloat(t) + dir).toFixed(decimals))
  // A negative value stepped up to zero comes out as -0; normalise it so
  // String and Object.is agree with the stored zero.
  return Object.is(next, -0) ? 0 : next
}
