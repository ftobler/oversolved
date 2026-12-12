// A latched layer's one user-facing sentence must name what stopped being
// pickable, and every rung of the ladder must have a noun: a new layer that
// silently fell back to "that geometry" would make the warning useless.
import { describe, it, expect } from 'vitest'
import { layerPickNoun, layerLatchedMessage } from '../latchReport'
import { EDGE_LAYER_NAME, PICK_LADDER } from '../layerNames'

describe('latch report wording', () => {
  it('names every pick ladder layer', () => {
    for (const rung of PICK_LADDER) {
      expect(layerPickNoun(rung.name), `${rung.name} has no user noun`).not.toBe('that geometry')
    }
  })

  it('falls back for a layer it does not know', () => {
    expect(layerPickNoun('notARealLayer')).toBe('that geometry')
  })

  it('says what stopped, why, and that it will retry', () => {
    expect(layerLatchedMessage(EDGE_LAYER_NAME)).toBe(
      'Picking on edges stopped after a drawing error; it will retry when the sketch changes.',
    )
  })
})
