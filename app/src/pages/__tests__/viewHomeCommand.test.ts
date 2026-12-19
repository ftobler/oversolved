import { describe, it, expect, vi } from 'vitest'
import { PART_COMMAND_SPECS } from '@/pages/commandEntries'
import { ASSEMBLY_COMMAND_SPECS } from '@/session/assemblyCommandSpecs'
import { assemblyContext, assemblyRegistry, partContext, partRegistry } from './commandFixtures'

// view_home is the one path behind the view cube's Home button and the `f`
// key in both editors. It moves the camera only, so it runs the page's home
// port once and is never an undo step.

describe('view_home', () => {
  it('runs the part home port once, outside and inside a sketch, and is not undoable', () => {
    const homeView = vi.fn()
    const registry = partRegistry(partContext({ homeView }))
    expect(registry.enabled('view_home')).toBe(true)
    expect(registry.execute('view_home').ok).toBe(true)
    expect(homeView).toHaveBeenCalledOnce()

    const spec = PART_COMMAND_SPECS.find(s => s.id === 'view_home')
    expect(spec?.undoable).toBe(false)
    expect(spec?.shortcut).toBe('f')

    // No sketch lock: a sketch edit keeps Home.
    const sketchState = partContext().state()
    const inSketch = partRegistry(partContext({ homeView, state: () => ({ ...sketchState, activeFeatureId: 'sk1' }) }))
    expect(inSketch.enabled('view_home')).toBe(true)
    expect(inSketch.execute('view_home').ok).toBe(true)
    expect(homeView).toHaveBeenCalledTimes(2)
  })

  it('runs the assembly home port once, touching no operation, and is not undoable', () => {
    const homeView = vi.fn()
    const runOperation = vi.fn()
    const registry = assemblyRegistry(assemblyContext({ homeView, runOperation }))
    expect(registry.execute('view_home').ok).toBe(true)
    expect(homeView).toHaveBeenCalledOnce()
    expect(runOperation).not.toHaveBeenCalled()

    const spec = ASSEMBLY_COMMAND_SPECS.find(s => s.id === 'view_home')
    expect(spec?.undoable).toBe(false)
    expect(spec?.shortcut).toBe('f')
  })

  it('gives the Fixed constraint command no shortcut', () => {
    expect(PART_COMMAND_SPECS.find(s => s.id === 'apply_fixed')?.shortcut).toBeUndefined()
  })
})
