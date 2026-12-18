import { describe, it, expect } from 'vitest'
import type { PartDoc, PartFinish } from '@/types/cad'
import { previewMutationFor } from '@/session/sessionDiff'

const styled = (finish?: PartFinish): PartDoc => ({
  version: 1,
  kind: 'part',
  part_style: {
    b1: { name: 'Body', color: '#ff0000', ...(finish !== undefined && { finish }) },
  },
})

describe('previewMutationFor', () => {
  it('treats a structurally identical finish object as unchanged', () => {
    const before = styled({ kind: 'fdm', up: 'z' })
    const after = styled({ kind: 'fdm', up: 'z' })
    expect(previewMutationFor(before, after)).toBeNull()
  })

  it('reports a structurally changed finish and ignores unchanged fields', () => {
    const before = styled({ kind: 'fdm', up: 'z' })
    const after = styled({ kind: 'fdm', up: 'x' })
    expect(previewMutationFor(before, after)).toEqual({
      type: 'preview_commit',
      description: 'edit b1: finish',
    })
  })

  it('reports a finish reset to smooth', () => {
    expect(previewMutationFor(styled({ kind: 'textured' }), styled())).toEqual({
      type: 'preview_commit',
      description: 'edit b1: finish',
    })
  })
})
