// @vitest-environment jsdom
// The toolbar's shown tab and its pink thumb, driven the way the page drives
// them: the thumb is pink while the shown tab is the evaluated one and neutral
// only while the user peeks at another tab. The peek lives only as long as the
// edit session it was chosen in.
import { describe, it, expect } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { usePartToolbarMode } from '@/pages/usePartToolbarMode'
import type { PartFeature } from '@/types/cad'

function feature(id: string, kind: string, suppressed = false): PartFeature {
  return { id, kind, suppressed } as unknown as PartFeature
}

const SKETCH_A = feature('skA', 'sketch')
const SKETCH_B = feature('skB', 'sketch')
const EXTRUDE = feature('ex1', 'extrude')
const CONVERT = feature('sm1', 'sheet_metal_start')

type Props = { editing: string | null; features: PartFeature[] }

function setup(initialProps: Props) {
  return renderHook(
    ({ editing, features }: Props) => usePartToolbarMode(editing, features),
    { initialProps },
  )
}

describe('usePartToolbarMode', () => {
  it('starts an empty part in Feature', () => {
    const { result } = setup({ editing: null, features: [] })
    expect(result.current.mode).toBe('feature')
    expect(result.current.evaluatedMode).toBe('feature')
    expect(result.current.openEditMode).toBeNull()
    expect(result.current.isAutomatic).toBe(true)
  })

  it('follows a sketch edit into Sketch and back out', () => {
    const { result, rerender } = setup({ editing: null, features: [SKETCH_A] })
    expect(result.current.mode).toBe('feature')
    expect(result.current.isAutomatic).toBe(true)

    rerender({ editing: 'skA', features: [SKETCH_A] })
    expect(result.current.mode).toBe('sketch')
    expect(result.current.evaluatedMode).toBe('sketch')
    expect(result.current.openEditMode).toBe('sketch')
    expect(result.current.isAutomatic).toBe(true)

    rerender({ editing: null, features: [SKETCH_A] })
    expect(result.current.mode).toBe('feature')
    expect(result.current.isAutomatic).toBe(true)
  })

  it('starts a sheet part on Sheet and returns there after a sketch edit', () => {
    const features = [SKETCH_A, CONVERT]
    const { result, rerender } = setup({ editing: null, features })
    expect(result.current.mode).toBe('sheet')
    expect(result.current.isAutomatic).toBe(true)

    rerender({ editing: 'skA', features })
    expect(result.current.mode).toBe('sketch')
    expect(result.current.isAutomatic).toBe(true)

    rerender({ editing: null, features })
    expect(result.current.mode).toBe('sheet')
    expect(result.current.isAutomatic).toBe(true)
  })

  it('keeps a manual Feature peek until the edit session changes', () => {
    const features = [SKETCH_A, CONVERT]
    const { result, rerender } = setup({ editing: null, features })

    act(() => { result.current.chooseMode('feature') })
    expect(result.current.mode).toBe('feature')
    expect(result.current.isAutomatic).toBe(false)

    // An unrelated rerender (a new array, same content) is not a new context.
    rerender({ editing: null, features: [...features] })
    expect(result.current.mode).toBe('feature')

    rerender({ editing: 'skA', features })
    expect(result.current.mode).toBe('sketch')
    expect(result.current.isAutomatic).toBe(true)

    rerender({ editing: null, features })
    expect(result.current.mode).toBe('sheet')
    expect(result.current.isAutomatic).toBe(true)
  })

  it('peeks at Feature during a sketch edit and returns to Sketch by choice', () => {
    const features = [SKETCH_A, CONVERT]
    const { result } = setup({ editing: 'skA', features })
    expect(result.current.mode).toBe('sketch')

    act(() => { result.current.chooseMode('feature') })
    expect(result.current.mode).toBe('feature')
    expect(result.current.isAutomatic).toBe(false)

    act(() => { result.current.chooseMode('sketch') })
    expect(result.current.mode).toBe('sketch')
    expect(result.current.isAutomatic).toBe(true)
  })

  it('drops a manual peek when the edit moves to another sketch', () => {
    const features = [SKETCH_A, SKETCH_B]
    const { result, rerender } = setup({ editing: 'skA', features })

    act(() => { result.current.chooseMode('feature') })
    expect(result.current.mode).toBe('feature')

    rerender({ editing: 'skB', features })
    expect(result.current.mode).toBe('sketch')
  })

  it('does not resurrect a dropped peek when the same sketch reopens', () => {
    const features = [SKETCH_A]
    const { result, rerender } = setup({ editing: 'skA', features })

    act(() => { result.current.chooseMode('feature') })
    rerender({ editing: null, features })
    rerender({ editing: 'skA', features })
    expect(result.current.mode).toBe('sketch')
  })

  it('keeps the thumb neutral across an unrelated rerender during a peek', () => {
    const features = [SKETCH_A, CONVERT]
    const { result, rerender } = setup({ editing: 'skA', features })

    act(() => { result.current.chooseMode('feature') })
    expect(result.current.mode).toBe('feature')
    expect(result.current.isAutomatic).toBe(false)

    rerender({ editing: 'skA', features: [...features] })
    expect(result.current.mode).toBe('feature')
    expect(result.current.isAutomatic).toBe(false)
  })

  it('is pink on every automatic tab and neutral only on a manual peek', () => {
    const features = [SKETCH_A, CONVERT, EXTRUDE]
    const { result, rerender } = setup({ editing: null, features })
    expect(result.current.isAutomatic).toBe(true)

    // An extrude edit on a sheet part evaluates to Sheet, which is automatic.
    rerender({ editing: 'ex1', features })
    expect(result.current.mode).toBe('sheet')
    expect(result.current.isAutomatic).toBe(true)

    rerender({ editing: 'skA', features })
    expect(result.current.isAutomatic).toBe(true)

    rerender({ editing: 'sm1', features })
    expect(result.current.mode).toBe('sheet')
    expect(result.current.isAutomatic).toBe(true)

    // A manual peek away from the evaluated tab is the only neutral thumb.
    act(() => { result.current.chooseMode('sketch') })
    expect(result.current.mode).toBe('sketch')
    expect(result.current.isAutomatic).toBe(false)

    // Choosing the evaluated tab back clears the peek and restores the pink.
    act(() => { result.current.chooseMode('sheet') })
    expect(result.current.isAutomatic).toBe(true)
  })
})
