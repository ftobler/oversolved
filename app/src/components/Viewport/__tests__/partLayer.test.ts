// Which body layer the viewport draws, decided away from the three tree so the
// rule holds if the Viewport is deleted. The ghost layer is the edit-time pair:
// pick bodies plus the preview the edited feature produces. A settling world
// keeps that layer: the exit solve has not applied yet, so the solid layer would
// paint the truncated preview as the model.
import { describe, it, expect } from 'vitest'
import { partLayerOf } from '@/components/Viewport/partUtils'

describe('partLayerOf', () => {
  it('draws the ghost layer while a feature edit is open', () => {
    expect(partLayerOf(true, 'editing')).toBe('ghost')
  })

  it('keeps the ghost layer while the exit solve settles', () => {
    expect(partLayerOf(false, 'settling')).toBe('ghost')
  })

  it('draws the solid layer once the world is full and the edit is closed', () => {
    expect(partLayerOf(false, 'full')).toBe('solid')
  })
})
