// The part editor's section chip on the shared pick-field path: a click arrives
// as a selection, exactly as the dispatcher writes it, and lands in the section
// store with the primitive it hit. It is viewer state, so no Mutation may leave.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { SectionPartPick } from '@/components/Viewport/SectionPartPick'
import { ToastProvider } from '@/contexts/ToastContext'
import { DEFAULT_PART_EDITOR_DATA, usePartEditorStore } from '@/stores/partEditorStore'
import { DEFAULT_SECTION_STATE, useSectionStore } from '@/stores/sectionStore'
import { setSketchCallback, useSketchEditorStore } from '@/stores/sketchEditorStore'
import { SECTION_HANDLE_FEATURE_ID } from '@/viewport/sectionHandle'

const h = vi.hoisted(() => ({ faceFrame: vi.fn() }))
vi.mock('@/viewport/faceFrameFromSolve', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/viewport/faceFrameFromSolve')>()),
  faceFrameFromSolve: (_parts: unknown, query: string, pickKey?: string) => h.faceFrame(query, pickKey),
}))

const FLAT = { normal: [0, 0, 1], center: [0, 0, 5] }
const A = 'ex1/body_ex1#face#0'
const B = 'ex1/body_ex1#face#1'
const onMutation = vi.fn()

const store = () => useSketchEditorStore.getState()
const plane = () => useSectionStore.getState().plane
const armed = () => store().activePickField?.featureId === SECTION_HANDLE_FEATURE_ID
const clickFace = (query: string, pickKey: string) => act(() => { store().toggleNormalSelection(query, pickKey) })
const chip = () => document.querySelector('.feature-pick-chip')!

beforeEach(() => {
  h.faceFrame.mockReset()
  h.faceFrame.mockReturnValue(FLAT)
  onMutation.mockReset()
  setSketchCallback('onMutation', onMutation)
  usePartEditorStore.setState({ ...DEFAULT_PART_EDITOR_DATA })
  useSectionStore.setState({ ...DEFAULT_SECTION_STATE, enabled: true })
  store().setActivePickField(null)
  store().clearNormalSelection()
  render(<ToastProvider><SectionPartPick /></ToastProvider>)
})

afterEach(() => {
  cleanup()
  setSketchCallback('onMutation', null)
})

describe('SectionPartPick', () => {
  it('stores the clicked face with its primitive, disarms and dispatches no mutation', () => {
    fireEvent.click(chip())
    clickFace('?04;face', A)

    expect(plane()).toEqual({ kind: 'query', query: '?04;face', pickKey: A })
    expect(armed()).toBe(false)
    expect(store().normalSelection.size).toBe(0)
    expect(onMutation).not.toHaveBeenCalled()
  })

  it('takes a reference plane as a builtin and a user plane by its solve key', () => {
    fireEvent.click(chip())
    act(() => { store().toggleNormalSelection('@builtin_plane_right') })
    expect(plane()).toEqual({ kind: 'builtin', id: 'right' })

    act(() => {
      usePartEditorStore.setState({
        features: [{ id: 'pln1', kind: 'plane' }],
        solveResults: { pln1: { plane_transform: { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: [0, 0, 3] } } },
      } as never)
    })
    fireEvent.click(chip())
    act(() => { store().toggleNormalSelection('@pln1') })
    expect(plane()).toEqual({ kind: 'query', query: 'pln1' })
  })

  it('refuses a sketch row, though a solved sketch carries a plane too', () => {
    h.faceFrame.mockReturnValue(null)
    act(() => {
      usePartEditorStore.setState({
        features: [{ id: 'sk1', kind: 'sketch' }],
        solveResults: { sk1: { plane_transform: { rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], origin: [0, 0, 3] } } },
      } as never)
    })
    fireEvent.click(chip())
    act(() => { store().toggleNormalSelection('@sk1') })
    expect(plane()).toEqual({ kind: 'builtin', id: 'front' })
    expect(armed()).toBe(true)
  })

  it('refuses a curved face with a reason and stays armed', () => {
    h.faceFrame.mockReturnValue(null)
    fireEvent.click(chip())
    clickFace('?04;round', A)

    expect(plane()).toEqual({ kind: 'builtin', id: 'front' })
    expect(armed()).toBe(true)
    expect(screen.getByText('Pick refused: pick a flat face or a plane')).toBeInTheDocument()
  })

  it('a second click on the held face removes it', () => {
    act(() => { useSectionStore.getState().setPlane({ kind: 'builtin', id: 'top' }) })
    fireEvent.click(chip())
    clickFace('?04;face', A)
    fireEvent.click(chip())
    // The held face is lit as the one primitive, not by its query.
    expect([...store().selectedPicks.get('?04;face')!]).toEqual([A])

    clickFace('?04;face', A)
    expect(plane()).toEqual({ kind: 'builtin', id: 'top' })
  })

  it('a click on a sibling face sharing the held query moves the section there', () => {
    // An imported body gives every face one query, so only the primitive tells
    // the two apart.
    fireEvent.click(chip())
    clickFace('?04;face', A)
    fireEvent.click(chip())
    clickFace('?04;face', B)

    expect(plane()).toEqual({ kind: 'query', query: '?04;face', pickKey: B })
    expect(armed()).toBe(false)
  })

  it('refuses a curved sibling of the held face and keeps the held one', () => {
    fireEvent.click(chip())
    clickFace('?04;face', A)
    fireEvent.click(chip())
    h.faceFrame.mockImplementation((_query: string, pickKey?: string) => (pickKey === B ? null : FLAT))
    clickFace('?04;face', B)

    expect(plane()).toEqual({ kind: 'query', query: '?04;face', pickKey: A })
    expect(armed()).toBe(true)
    expect([...store().selectedPicks.get('?04;face')!]).toEqual([A])
  })

  it('gives way to a feature chip and drops its own field on unmount only', () => {
    fireEvent.click(chip())
    act(() => { store().setActivePickField({ featureId: 'ex1', field: 'faces' }) })
    expect(chip()).not.toHaveClass('picking')
    cleanup()
    expect(store().activePickField).toMatchObject({ featureId: 'ex1' })
  })
})
