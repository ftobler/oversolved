// The one verdict shape a tool gate and a command spec share, and the button
// state it renders: a locked tool keeps its title, because the tip names the
// action in every state and only the greyed look says it cannot run.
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

  it('keeps the title verbatim and only disables a locked tool', () => {
    expect(toolButtonState('Edge flange', 'needs a sheet metal part')).toEqual({
      title: 'Edge flange',
      disabled: true,
    })
  })

  it('never renames a title with the verdict', () => {
    const reason = 'needs a sheet metal part'
    const locked = toolButtonState('Edge flange', reason)
    const open = toolButtonState('Edge flange', true)
    expect(locked.title).toBe(open.title)
    expect(locked.title).not.toContain(reason)
  })
})
