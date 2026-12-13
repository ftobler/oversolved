// @vitest-environment node
//
// The refusal rule as a test: a fillet or chamfer that cannot be built says so
// and names what was asked, never why. A diagnosis guessed from a measurement
// was sometimes wrong (a radius that promised a limit refused below it too), so
// none is allowed back in (user decision, 2026-12-13). Pure, over the message
// builder: a later cause, limit or fix fails here by name.

import { describe, it, expect } from 'vitest'
import { refusedBlend, refusedEdge } from '../edgeRefusalMessage'

const FORBIDDEN = /use <|consumes|try a smaller|tangent|near-tangent|end face|because/

describe('the refusal wording', () => {
  const inputs: [string, string][] = [
    ['body_ex1', 'radius 1'],
    ['body_ex1', 'radius 0.3'],
    ['body_ex1', 'radius 0.000001'],
    ['body_7', 'radius 9'],
    ['body_b', 'distance 0.25'],
    ['body_b', 'distance 0.1 and distance2 0.25'],
    ['body_b', 'distance 1 at 45 deg'],
  ]

  it.each(inputs)('a refused blend on %s with %s says only that it could not be built', (part, asked) => {
    for (const kind of ['fillet', 'chamfer']) {
      const text = `${kind}: ${refusedBlend(part, asked)}`
      expect(text).toContain('could not be built')
      expect(text).toContain(asked)
      expect(text).not.toMatch(FORBIDDEN)
    }
  })

  it('names a skipped edge by its position and geometry, with no cause', () => {
    const text = refusedEdge(3, 'line at [0, 2, 20]')
    expect(text).toBe('edges[3] (line at [0, 2, 20]): could not be built')
    expect(text).not.toMatch(FORBIDDEN)
  })
})
