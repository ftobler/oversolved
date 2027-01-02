// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useCommandRegistryWithContext } from '@/contexts/CommandRegistryContext'
import { noParams, type CommandContext, type CommandSpec } from '@/utils/core/commandSpec'
import { okResult } from '@/session/result'

// The page hook owns one registry for the whole editor mount: a new context
// object must keep the same table, read the newest context through its getter,
// and announce the change once so subscribed toolbars re-read their verdicts.
interface FixtureContext extends CommandContext {
  editor: 'part'
  canUndo: boolean
}

function fixtureSpec(): CommandSpec<FixtureContext, null> {
  return {
    id: 'undo',
    label: 'Undo',
    category: 'edit',
    params: noParams(),
    enabled: ctx => ctx.canUndo ? true : 'nothing to undo',
    run: () => okResult(),
    undoable: true,
  }
}

describe('useCommandRegistryWithContext', () => {
  it('keeps one registry instance and reads the newest context across rerenders', () => {
    const { result, rerender } = renderHook(
      ({ context }: { context: FixtureContext }) => useCommandRegistryWithContext(context),
      { initialProps: { context: { editor: 'part', canUndo: false } } },
    )
    const registry = result.current
    registry.register(fixtureSpec())
    expect(registry.enabled('undo')).toBe('nothing to undo')

    rerender({ context: { editor: 'part', canUndo: true } })

    expect(result.current).toBe(registry)
    expect(registry.enabled('undo')).toBe(true)
    expect(registry.has('undo')).toBe(true)
  })

  it('notifies a revision subscriber once per context change and not for the same object', () => {
    const listener = vi.fn()
    const { result, rerender } = renderHook(
      ({ context }: { context: FixtureContext }) => useCommandRegistryWithContext(context),
      { initialProps: { context: { editor: 'part', canUndo: false } } },
    )
    const registry = result.current
    registry.register(fixtureSpec())
    const before = registry.revision()
    const unsubscribe = registry.subscribe(listener)

    rerender({ context: { editor: 'part', canUndo: true } })
    expect(listener).toHaveBeenCalledTimes(1)
    expect(registry.revision()).toBe(before + 1)

    // The rerender below passes a fresh object, but reusing the exact same
    // object must not announce: identity is the change signal.
    const held = { editor: 'part' as const, canUndo: true }
    rerender({ context: held })
    expect(listener).toHaveBeenCalledTimes(2)
    rerender({ context: held })
    expect(listener).toHaveBeenCalledTimes(2)

    unsubscribe()
  })
})
