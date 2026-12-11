// The one verdict shape a tool gate and a command spec share, and the button
// state it renders: a locked tool keeps its title and appends the reason, so a
// greyed button says why it is greyed.
import { describe, it, expect } from 'vitest'
import { gate, toolButtonState } from '@/utils/toolGate'

describe('gate', () => {
  it('is true when the tool is available', () => {
    expect(gate(true, 'needs a sheet metal part')).toBe(true)
  })

  it('is the reason when it is not', () => {
    expect(gate(false, 'needs a sheet metal part')).toBe('needs a sheet metal part')
  })
})

describe('toolButtonState', () => {
  it('keeps the action title and enables an available tool', () => {
    expect(toolButtonState('Edge flange', true)).toEqual({
      title: 'Edge flange',
      disabled: false,
    })
  })

  it('appends the reason and disables a locked tool', () => {
    expect(toolButtonState('Edge flange', 'needs a sheet metal part')).toEqual({
      title: 'Edge flange: needs a sheet metal part',
      disabled: true,
    })
  })
})
