// @vitest-environment node
// The consumer for `sessionTranscript.ts`: the frozen step vocabulary plays
// through the real DocSession (and therefore the Rust session) once, so the
// driver cannot rot while nothing calls it.
import { describe, it, expect } from 'vitest'
import { runSessionTranscript } from './sessionTranscript'
import type { TranscriptStep } from '@/hooks/__tests__/historyTranscript'
import { makeDoc, makeSketch } from '@/utils/core/testFixture'

const lineDoc = () => makeDoc(makeSketch('sk1', {
  entities: [{ id: 'l1', kind: 'line' }],
  initial: { l1: [0, 0, 10, 0] },
}))

describe('the session transcript driver', () => {
  it('plays the edit, placement, save and history steps to the frozen end state', () => {
    const steps: TranscriptStep[] = [
      { kind: 'mutation', mutation: { type: 'rename_feature', featureId: 'sk1', label: 'a' } },
      { kind: 'undo' },
      { kind: 'redo' },
      { kind: 'sessionStart', suppressed: true, featureId: 'sk1' },
      { kind: 'mutation', mutation: { type: 'rename_feature', featureId: 'sk1', label: 'b' } },
      { kind: 'sessionCancel' },
      { kind: 'placementArm' },
      { kind: 'mutation', mutation: {
        type: 'add_constraint', id: 'c_len_1', featureId: 'sk1', kind: 'length',
        targets: ['entity:sk1:l1'], value: 10,
      } },
      { kind: 'placementCancel' },
      { kind: 'mutation', mutation: { type: 'set_length_unit', unit: 'inch' } },
      { kind: 'save' },
      { kind: 'undo' },
    ]

    const result = runSessionTranscript(lineDoc(), steps)

    const sketch = result.doc?.features?.find(feature => feature.id === 'sk1')
    expect(sketch?.kind === 'sketch' ? sketch.label : undefined).toBe('a')
    expect(result.doc?.length_unit).toBeUndefined()
    expect(sketch?.kind === 'sketch' ? sketch.constraints : undefined).toEqual([])
    expect(result.undoLabels).toEqual(['rename sk1 to a'])
    expect(result.redoLabels).toEqual(['set length unit to inch'])
    expect(result.dirty).toBe(true)
    expect(result.editorState).toMatchObject({ editingFeatureId: null, rollbackPosition: 1 })
  })
})
