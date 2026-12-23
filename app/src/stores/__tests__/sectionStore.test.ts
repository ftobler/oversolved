// The section is viewer state: it may be toggled and moved freely, but it must
// never reach the document, the undo stacks or the preferences port. Defaults
// keep the scene exactly as it was before the feature existed.
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { backendBundle } from '@/adapters/backend'
import { DEFAULT_PART_EDITOR_DATA, usePartEditorStore } from '@/stores/partEditorStore'
import {
  DEFAULT_SECTION_STATE, SECTION_SOURCE_GONE_REASON, sectionCardVisible, sectionControlsShown, useSectionStore,
} from '@/stores/sectionStore'

describe('section store', () => {
  beforeEach(() => {
    useSectionStore.setState({ ...DEFAULT_SECTION_STATE })
    usePartEditorStore.setState({ ...DEFAULT_PART_EDITOR_DATA })
    vi.restoreAllMocks()
  })

  it('starts off, on the front plane, unflipped and unoffset', () => {
    const state = useSectionStore.getState()
    expect(state.enabled).toBe(false)
    expect(state.plane).toEqual({ kind: 'builtin', id: 'front' })
    expect(state.offset).toBe(0)
    expect(state.flipped).toBe(false)
    expect(state.disabledReason).toBeNull()
    expect(state.picking).toBe(false)
    expect(state.handleHeld).toBe(false)
    expect(state.resolved).toBe(false)
    expect(state.capturing).toBe(false)
  })

  it('toggles, flips and resets without touching the document', () => {
    const before = usePartEditorStore.getState()
    const save = vi.spyOn(backendBundle.preferences, 'save')

    useSectionStore.getState().setEnabled(true)
    useSectionStore.getState().setOffset(12.5)
    useSectionStore.getState().toggleFlipped()

    expect(useSectionStore.getState().enabled).toBe(true)
    expect(useSectionStore.getState().offset).toBe(12.5)
    expect(useSectionStore.getState().flipped).toBe(true)
    // No document write, no history entry and no preference write.
    expect(usePartEditorStore.getState().doc).toBe(before.doc)
    expect(usePartEditorStore.getState().features).toBe(before.features)
    expect(save).not.toHaveBeenCalled()

    useSectionStore.getState().reset()
    expect(useSectionStore.getState().enabled).toBe(false)
    expect(useSectionStore.getState().offset).toBe(0)
    expect(useSectionStore.getState().flipped).toBe(false)
  })

  it('resets the tilt when a new source is chosen and on reset', () => {
    useSectionStore.getState().setTilt({ pitch: 0.4, yaw: 0.2 })
    expect(useSectionStore.getState().tilt).toEqual({ pitch: 0.4, yaw: 0.2 })

    useSectionStore.getState().setPlane({ kind: 'builtin', id: 'top' })
    expect(useSectionStore.getState().tilt).toEqual({ pitch: 0, yaw: 0 })

    useSectionStore.getState().setTilt({ pitch: 0.4, yaw: 0.2 })
    useSectionStore.getState().resetTilt()
    expect(useSectionStore.getState().tilt).toEqual({ pitch: 0, yaw: 0 })

    useSectionStore.getState().setTilt({ pitch: 0.4, yaw: 0.2 })
    useSectionStore.getState().reset()
    expect(useSectionStore.getState().tilt).toEqual({ pitch: 0, yaw: 0 })
  })

  it('clamps a tilt past 85 degrees and refuses a non-finite one', () => {
    useSectionStore.getState().setTilt({ pitch: Math.PI / 2, yaw: 0 })
    expect(useSectionStore.getState().tilt.pitch).toBeCloseTo(85 * Math.PI / 180, 10)

    useSectionStore.getState().setTilt({ pitch: 0.3, yaw: 0 })
    useSectionStore.getState().setTilt({ pitch: Number.NaN, yaw: 0 })
    expect(useSectionStore.getState().tilt).toEqual({ pitch: 0.3, yaw: 0 })
  })

  it('refuses a non-finite offset instead of moving the plane to NaN', () => {
    useSectionStore.getState().setOffset(4)
    useSectionStore.getState().setOffset(Number.NaN)
    expect(useSectionStore.getState().offset).toBe(4)
    useSectionStore.getState().setOffset(Number.POSITIVE_INFINITY)
    expect(useSectionStore.getState().offset).toBe(4)
  })

  it('stores a picked plane or face and clears the pick arm', () => {
    useSectionStore.getState().setPicking(true)
    useSectionStore.getState().setPlane({ kind: 'query', query: '?04;abcd' })
    expect(useSectionStore.getState().plane).toEqual({ kind: 'query', query: '?04;abcd' })
    useSectionStore.getState().setPicking(false)
    expect(useSectionStore.getState().picking).toBe(false)
  })

  it('rounds the offset to three decimals and folds a negative zero', () => {
    useSectionStore.getState().setOffset(1.23456)
    expect(useSectionStore.getState().offset).toBe(1.235)
    useSectionStore.getState().setOffset(-0.0001)
    expect(Object.is(useSectionStore.getState().offset, 0)).toBe(true)
  })

  it('returns a removed pick to the last builtin plane used', () => {
    useSectionStore.getState().setPlane({ kind: 'builtin', id: 'right' })
    useSectionStore.getState().setPlane({ kind: 'query', query: '?04;abcd' })
    useSectionStore.getState().clearPicked()
    expect(useSectionStore.getState().plane).toEqual({ kind: 'builtin', id: 'right' })
  })

  it('cancels an armed pick without changing the section', () => {
    useSectionStore.getState().setEnabled(true)
    useSectionStore.getState().setPicking(true)
    useSectionStore.getState().cancelPicking()

    expect(useSectionStore.getState().picking).toBe(false)
    expect(useSectionStore.getState().plane).toEqual({ kind: 'builtin', id: 'front' })
  })

  it('publishes the resolved flag and the capture flag without touching the document', () => {
    useSectionStore.getState().setResolved(true)
    expect(useSectionStore.getState().resolved).toBe(true)
    useSectionStore.getState().setCapturing(true)
    expect(useSectionStore.getState().capturing).toBe(true)
    useSectionStore.getState().setCapturing(false)
    expect(useSectionStore.getState().capturing).toBe(false)
  })

  it('disables with a reason when the source stops resolving, and clears it on a manual toggle', () => {
    useSectionStore.getState().setEnabled(true)
    useSectionStore.getState().disable(SECTION_SOURCE_GONE_REASON)
    expect(useSectionStore.getState().enabled).toBe(false)
    expect(useSectionStore.getState().disabledReason).toBe(SECTION_SOURCE_GONE_REASON)

    useSectionStore.getState().setEnabled(true)
    expect(useSectionStore.getState().disabledReason).toBeNull()
  })
})

describe('hiding the section controls', () => {
  const cut = () => {
    const { enabled, plane, offset, tilt, flipped, resolved } = useSectionStore.getState()
    return { enabled, plane, offset, tilt, flipped, resolved }
  }

  beforeEach(() => {
    useSectionStore.setState({ ...DEFAULT_SECTION_STATE })
    const store = useSectionStore.getState()
    store.setEnabled(true)
    store.setPlane({ kind: 'query', query: '?04;abcd' })
    store.setOffset(12.5)
    store.setTilt({ pitch: 0.3, yaw: 0.1 })
    store.setFlipped(true)
    store.setResolved(true)
  })

  it('keeps the cut as it is and reopens on the same one', () => {
    const before = cut()
    useSectionStore.getState().closeControls()
    expect(cut()).toEqual(before)
    expect(sectionControlsShown(useSectionStore.getState())).toBe(false)
    expect(sectionCardVisible(useSectionStore.getState())).toBe(false)

    useSectionStore.getState().openControls()
    expect(cut()).toEqual(before)
    expect(sectionControlsShown(useSectionStore.getState())).toBe(true)
    expect(sectionCardVisible(useSectionStore.getState())).toBe(true)
  })

  it('drops an armed pick and a held handle', () => {
    useSectionStore.getState().setPicking(true)
    useSectionStore.getState().setHandleHeld(true)
    useSectionStore.getState().closeControls()
    expect(useSectionStore.getState().picking).toBe(false)
    expect(useSectionStore.getState().handleHeld).toBe(false)
  })

  it('opens the card again when the section is turned off and on', () => {
    useSectionStore.getState().closeControls()
    useSectionStore.getState().setEnabled(false)
    expect(sectionCardVisible(useSectionStore.getState())).toBe(false)
    useSectionStore.getState().setEnabled(true)
    expect(sectionCardVisible(useSectionStore.getState())).toBe(true)
  })

  it('brings the card back with the reason when the source is gone', () => {
    useSectionStore.getState().closeControls()
    useSectionStore.getState().disable(SECTION_SOURCE_GONE_REASON)
    expect(sectionCardVisible(useSectionStore.getState())).toBe(true)
    expect(sectionControlsShown(useSectionStore.getState())).toBe(false)
    useSectionStore.getState().setEnabled(true)
    expect(sectionControlsShown(useSectionStore.getState())).toBe(true)
  })

  it('is forgotten on reset', () => {
    useSectionStore.getState().closeControls()
    useSectionStore.getState().reset()
    expect(useSectionStore.getState().controlsOpen).toBe(true)
  })
})
