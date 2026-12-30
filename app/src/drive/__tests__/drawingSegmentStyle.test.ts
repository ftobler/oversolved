// @vitest-environment node
//
// segmentStyle mirrors drawing-core's segment_style table: break first, then
// sewn/outline, then smooth, then the plain visible/sharp fallthrough. This
// pins every one of the 64 HLR classes under all six hidden_lines x
// tangent_edges combinations, so a class the producer can emit cannot drift
// from the Rust classification by one branch order.

import { describe, expect, it } from 'vitest'
import { segmentStyle } from '../headlessDrawing'
import type { TangentEdges } from '@/types/generated/drawing'

type Style = 'visible' | 'hidden' | 'thin' | null

// Transcribed from drawing-core/src/style.rs segment_style, not from the TS
// mirror: break (0x20) wins over every other bit, a visible break is thin
// and a hidden break is dropped whatever the view options say.
function expected(cls: number, hidden: boolean, tangent: TangentEdges): Style {
  if ((cls & 0x20) !== 0) return (cls & 0x01) !== 0 ? 'thin' : null
  if ((cls & (0x08 | 0x10)) !== 0) {
    if ((cls & 0x01) !== 0) return 'visible'
    return hidden ? 'hidden' : null
  }
  if ((cls & 0x04) !== 0) {
    if ((cls & 0x01) === 0) return null
    return tangent === 'hidden' ? null : tangent === 'thin' ? 'thin' : 'visible'
  }
  if ((cls & 0x01) !== 0) return 'visible'
  return (cls & 0x02) !== 0 && hidden ? 'hidden' : null
}

describe('segmentStyle', () => {
  it('matches the Rust style table for all 64 classes under all six option combinations', () => {
    const tangents: TangentEdges[] = ['hidden', 'thin', 'visible']
    for (const hidden of [false, true]) {
      for (const tangent of tangents) {
        for (let cls = 0; cls < 64; cls++) {
          expect(segmentStyle(cls, { hidden, tangent }), `class ${cls.toString(16)} hidden=${hidden} tangent=${tangent}`)
            .toBe(expected(cls, hidden, tangent))
        }
      }
    }
  })

  it('counts a visible break as thin and drops a hidden break, ahead of sewn, outline and smooth', () => {
    for (const tangent of ['hidden', 'thin', 'visible'] as TangentEdges[]) {
      for (const hidden of [false, true]) {
        expect(segmentStyle(0x21, { hidden, tangent })).toBe('thin')
        expect(segmentStyle(0x20, { hidden, tangent })).toBeNull()
        // Break with sewn, outline or smooth bits set still follows break first.
        expect(segmentStyle(0x29, { hidden, tangent })).toBe('thin')
        expect(segmentStyle(0x31, { hidden, tangent })).toBe('thin')
        expect(segmentStyle(0x25, { hidden, tangent })).toBe('thin')
        expect(segmentStyle(0x28, { hidden, tangent })).toBeNull()
        expect(segmentStyle(0x30, { hidden, tangent })).toBeNull()
        expect(segmentStyle(0x24, { hidden, tangent })).toBeNull()
      }
    }
  })
})
