// The derive_part command opens the source picker only outside a sketch or
// feature edit; its verdict shares the sketch lock wording and names the open
// feature edit.
import { describe, it, expect, beforeEach } from 'vitest'
import { PART_COMMAND_SPECS } from '@/pages/commandEntries'
import { DERIVE_FEATURE_EDIT_LOCK } from '@/session/partCommandSpecs'
import { NEEDS_CLOSED_SKETCH } from '@/utils/sketchTool'
import { useEditorState } from '@/hooks/useEditorState'
import { partContext, partRegistry } from './commandFixtures'
import { vi } from 'vitest'

describe('derive_part command gate', () => {
  beforeEach(() => {
    useEditorState.setState({ activeFeatureId: null, editingFeatureId: null })
  })

  it('opens the picker in the part editor when no edit is open', () => {
    const openDerivePicker = vi.fn()
    const registry = partRegistry(partContext({ openDerivePicker }))
    expect(registry.enabled('derive_part')).toBe(true)
    expect(registry.execute('derive_part')).toEqual({ ok: true, createdIds: [] })
    expect(openDerivePicker).toHaveBeenCalledOnce()
  })

  it('is locked by a sketch edit with the shared sketch wording', () => {
    useEditorState.setState({ activeFeatureId: 'sk1', editingFeatureId: 'sk1' })
    const openDerivePicker = vi.fn()
    const registry = partRegistry(partContext({ openDerivePicker }))
    expect(registry.enabled('derive_part')).toBe(NEEDS_CLOSED_SKETCH)
    expect(registry.execute('derive_part')).toMatchObject({
      ok: false, code: 'refused', message: NEEDS_CLOSED_SKETCH,
    })
    expect(openDerivePicker).not.toHaveBeenCalled()
  })

  it('is locked while a non-sketch feature edit is open', () => {
    useEditorState.setState({ activeFeatureId: null, editingFeatureId: 'ex1' })
    const openDerivePicker = vi.fn()
    const registry = partRegistry(partContext({ openDerivePicker }))
    expect(registry.enabled('derive_part')).toBe(DERIVE_FEATURE_EDIT_LOCK)
    expect(registry.execute('derive_part')).toMatchObject({
      ok: false, code: 'refused', message: DERIVE_FEATURE_EDIT_LOCK,
    })
    expect(openDerivePicker).not.toHaveBeenCalled()
    expect(PART_COMMAND_SPECS.some(spec => spec.id === 'derive_part')).toBe(true)
  })
})
