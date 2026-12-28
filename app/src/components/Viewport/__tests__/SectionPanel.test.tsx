// The section card's own controls: plane tabs, the face-or-plane chip, offset
// box, tilt, reverse and Exit. It is presentational over the section store, so
// these tests need no viewport and no document: the store is the subject's whole
// input. The card is one component in both editors; only the chip differs.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { SectionPanel as SectionCard, type SectionPanelProps } from '@/components/Viewport/SectionPanel'
import { SectionPartPick } from '@/components/Viewport/SectionPartPick'
import { SectionAssemblyPick } from '@/components/Viewport/SectionAssemblyPick'
import { DEFAULT_SECTION_STATE, useSectionStore } from '@/stores/sectionStore'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { DEFAULT_ASSEMBLY_EDITOR_DATA, useAssemblyStore } from '@/stores/assemblyStore'
import { SECTION_HANDLE_FEATURE_ID } from '@/viewport/sectionHandle'
import type { PartFeature } from '@/types/cad'

/** The card as the part editor mounts it. */
function SectionPanel(props: Omit<SectionPanelProps, 'pick'>) {
  return <SectionCard pick={<SectionPartPick />} {...props} />
}

/** The card as the assembly editor mounts it. */
function AssemblySectionPanel() {
  return (
    <SectionCard
      pick={<SectionAssemblyPick labelFor={() => 'Bracket'} kindOf={() => 'plane'} />}
    />
  )
}

const chipText = () => document.querySelector('.section-panel .feature-pick-chip')!.textContent
const FACE_REF = { part: 'inst_a', anchor: 'f0' }

const FEATURES = [
  { id: 'ex1', kind: 'extrude', label: 'Extrude 1', extrude: { sketch: [], distance: 1 } },
  { id: 'pln1', kind: 'plane', label: 'Plane 1' },
] as PartFeature[]

function reset(): void {
  useSectionStore.setState({ ...DEFAULT_SECTION_STATE })
  useSketchEditorStore.setState({ activePickField: null, chipOwnedSelection: new Set() })
  usePartEditorStore.setState({
    partLabels: { body_ex1: 'Plate' },
    features: FEATURES,
  })
  useAssemblyStore.getState().setSnapshot(DEFAULT_ASSEMBLY_EDITOR_DATA)
  useAssemblyStore.setState({ activeMateField: null })
}

const offsetBox = () => screen.getByRole('textbox', { name: /Section offset/ }) as HTMLInputElement
const pitchBox = () => screen.getByRole('textbox', { name: /Section pitch/ }) as HTMLInputElement
const yawBox = () => screen.getByRole('textbox', { name: /Section yaw/ }) as HTMLInputElement
const DEG = Math.PI / 180

beforeEach(() => {
  vi.restoreAllMocks()
  reset()
})

describe('SectionPanel visibility', () => {
  it('renders nothing while the section is off and there is no reason', () => {
    render(<SectionPanel />)
    expect(screen.queryByText('Section')).toBeNull()
  })

  it('renders the card while the section is on', () => {
    useSectionStore.setState({ enabled: true })
    render(<SectionPanel />)
    expect(screen.getByText('Section')).toBeInTheDocument()
    expect(document.querySelector('.section-panel')).not.toBeNull()
  })

  it('stays during a thumbnail capture, which reads the canvas only', () => {
    useSectionStore.setState({ enabled: true, capturing: true })
    render(<SectionPanel />)
    expect(screen.getByText('Section')).toBeInTheDocument()
  })

  it('shows why a section turned itself off, with a way back on', () => {
    useSectionStore.setState({ enabled: false, disabledReason: 'the picked face is gone' })
    render(<SectionPanel />)

    expect(screen.getByText('the picked face is gone')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Turn on again' }))
    expect(useSectionStore.getState().enabled).toBe(true)
    expect(useSectionStore.getState().disabledReason).toBeNull()
  })
})

describe('SectionPanel Exit', () => {
  it('sits last in the header and turns the section off', () => {
    useSectionStore.setState({ enabled: true })
    render(<SectionPanel />)
    fireEvent.click(screen.getByText('(pick face or plane)'))
    expect(useSketchEditorStore.getState().activePickField?.featureId).toBe(SECTION_HANDLE_FEATURE_ID)

    const header = document.querySelector('.card-header')!
    const exit = screen.getByRole('button', { name: 'Exit section view' })
    expect(header.lastElementChild).toBe(exit)

    fireEvent.click(exit)
    expect(useSectionStore.getState().enabled).toBe(false)
    // An armed chip nobody can see would eat the next click.
    expect(useSketchEditorStore.getState().activePickField).toBeNull()
    expect(screen.queryByText('Section')).toBeNull()
  })
})

describe('SectionPanel tick', () => {
  const tick = () => screen.getByRole('button', { name: 'Keep the section and hide its controls' })

  it('sits left of the X, closes the card and leaves the section on', () => {
    useSectionStore.setState({ enabled: true, offset: 5 })
    render(<SectionPanel />)
    expect(tick()).toHaveClass('feature-ok-btn')
    const exit = screen.getByRole('button', { name: 'Exit section view' })
    expect(tick().nextElementSibling).toBe(exit)
    // Ending the section throws it away, so the X wears the red of the pair.
    expect(exit).toHaveClass('feature-cancel-btn')
    expect(exit).not.toHaveClass('feature-neutral-btn')

    fireEvent.click(tick())
    expect(screen.queryByText('Section')).toBeNull()
    expect(useSectionStore.getState().enabled).toBe(true)
    expect(useSectionStore.getState().offset).toBe(5)
  })

  it('drops the armed chip in both editors', () => {
    useSectionStore.setState({ enabled: true })
    const part = render(<SectionPanel />)
    fireEvent.click(screen.getByText('(pick face or plane)'))
    expect(useSketchEditorStore.getState().activePickField?.featureId).toBe(SECTION_HANDLE_FEATURE_ID)
    fireEvent.click(tick())
    expect(useSketchEditorStore.getState().activePickField).toBeNull()
    part.unmount()

    act(() => { useSectionStore.getState().openControls() })
    render(<AssemblySectionPanel />)
    fireEvent.click(screen.getByText('(pick face or plane)'))
    expect(useSectionStore.getState().picking).toBe(true)
    fireEvent.click(tick())
    expect(useSectionStore.getState().picking).toBe(false)
  })

  it('is not offered on a section that turned itself off: there is none to keep', () => {
    useSectionStore.setState({ enabled: false, disabledReason: 'the picked face is gone' })
    render(<SectionPanel />)
    expect(screen.queryByRole('button', { name: 'Keep the section and hide its controls' })).toBeNull()
    // Nothing is left to lose either, so the X stays neutral.
    const exit = screen.getByRole('button', { name: 'Exit section view' })
    expect(exit).toHaveClass('feature-neutral-btn')
    expect(exit).not.toHaveClass('feature-cancel-btn')
  })
})

describe('SectionPanel plane', () => {
  it('selects a builtin plane and marks the active one', () => {
    useSectionStore.setState({ enabled: true })
    render(<SectionPanel />)

    expect(screen.getByRole('button', { name: 'Front' })).toHaveAttribute('aria-pressed', 'true')
    fireEvent.click(screen.getByRole('button', { name: 'Top' }))
    expect(useSectionStore.getState().plane).toEqual({ kind: 'builtin', id: 'top' })
    expect(screen.getByRole('button', { name: 'Top' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Front' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('arms the shared pick field from the chip and disarms it from the same chip', () => {
    useSectionStore.setState({ enabled: true })
    useSketchEditorStore.setState({ activePickField: { featureId: 'ex1', field: 'faces' } })
    render(<SectionPanel />)

    // One armed field at a time: the feature's own chip gives way.
    fireEvent.click(screen.getByText('(pick face or plane)'))
    expect(useSketchEditorStore.getState().activePickField)
      .toMatchObject({ featureId: SECTION_HANDLE_FEATURE_ID, field: 'plane' })
    fireEvent.click(screen.getByText('(pick face or plane)'))
    expect(useSketchEditorStore.getState().activePickField).toBeNull()
  })

  it('lights no segment for a picked face, and a segment click empties the chip', () => {
    useSectionStore.setState({ enabled: true, plane: { kind: 'query', query: '@body_ex1/face/3' } })
    render(<SectionPanel />)

    for (const name of ['Front', 'Top', 'Right']) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'false')
    }
    fireEvent.click(screen.getByRole('button', { name: 'Top' }))
    expect(screen.getByRole('button', { name: 'Top' })).toHaveAttribute('aria-pressed', 'true')
    expect(chipText()).toBe('(pick face or plane)')
  })

  it('returns to the last builtin plane from the chip X and arms the chip', () => {
    useSectionStore.setState({ enabled: true })
    render(<SectionPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Right' }))
    act(() => { useSectionStore.getState().setPlane({ kind: 'query', query: '@body_ex1/face/3' }) })

    fireEvent.click(screen.getByRole('button', { name: 'Remove Face of Extrude 1' }))
    expect(useSectionStore.getState().plane).toEqual({ kind: 'builtin', id: 'right' })
    expect(useSketchEditorStore.getState().activePickField?.featureId).toBe(SECTION_HANDLE_FEATURE_ID)
  })

  it('names a picked body-face query by the face, not the whole part', () => {
    // A section pick stores the face's key. The body-pick label would answer
    // "Plate", which hides that a face was picked.
    useSectionStore.setState({
      enabled: true,
      plane: { kind: 'query', query: '@body_ex1/face/3' },
    })
    render(<SectionPanel />)

    expect(chipText()).toBe('Face of Extrude 1')
    expect(screen.queryByText('Plate')).toBeNull()
    expect(screen.queryByText('@body_ex1/face/3')).toBeNull()
  })

  it('names a picked ancestry face query too', () => {
    useSectionStore.setState({
      enabled: true,
      plane: { kind: 'query', query: '?9;@body_ex1:flatface' },
    })
    render(<SectionPanel />)

    expect(chipText()).toBe('Face of Extrude 1')
    expect(screen.queryByText('?9;@body_ex1:flatface')).toBeNull()
  })

  it('resolves a user plane stored as a bare feature id', () => {
    // The source keeps the solve-result key, which has no `@`.
    useSectionStore.setState({
      enabled: true,
      plane: { kind: 'query', query: 'pln1' },
    })
    render(<SectionPanel />)

    expect(chipText()).toBe('Plane 1')
    expect(screen.queryByText('pln1')).toBeNull()
  })
})

describe('SectionPanel in the assembly', () => {
  const rowLabels = () => [...document.querySelectorAll('.section-panel .feature-field-label')].map(el => el.textContent)

  it('shows the same rows in the same order as the part editor', () => {
    useSectionStore.setState({ enabled: true })
    const part = render(<SectionPanel />)
    const rows = rowLabels()
    part.unmount()
    render(<AssemblySectionPanel />)
    expect(rowLabels()).toEqual(rows)
    expect(rows).toEqual(['Plane', 'Face or plane', 'Offset', 'Pitch', 'Yaw', 'Reverse'])
    expect(chipText()).toBe('(pick face or plane)')
  })

  it('names a picked face by its instance and returns to the last builtin on X', () => {
    useSectionStore.setState({ enabled: true, lastBuiltin: 'top', plane: { kind: 'mate_ref', ref: FACE_REF } })
    render(<AssemblySectionPanel />)

    expect(chipText()).toBe('Face of Bracket')
    fireEvent.click(screen.getByRole('button', { name: 'Remove Face of Bracket' }))
    expect(useSectionStore.getState().plane).toEqual({ kind: 'builtin', id: 'top' })
    expect(useSectionStore.getState().picking).toBe(true)
  })

  it('keeps an armed chip through the thumbnail capture of a save', () => {
    useSectionStore.setState({ enabled: true })
    render(<AssemblySectionPanel />)
    fireEvent.click(screen.getByText('(pick face or plane)'))
    act(() => { useSectionStore.getState().setCapturing(true) })
    act(() => { useSectionStore.getState().setCapturing(false) })
    expect(useSectionStore.getState().picking).toBe(true)
  })

  it('arms one chip at a time, section or mate', () => {
    useSectionStore.setState({ enabled: true })
    useAssemblyStore.setState({ activeMateField: { featureId: 'm1', field: 'ref_a' } })
    render(<AssemblySectionPanel />)

    fireEvent.click(screen.getByText('(pick face or plane)'))
    expect(useSectionStore.getState().picking).toBe(true)
    expect(useAssemblyStore.getState().activeMateField).toBeNull()

    act(() => { useAssemblyStore.getState().setActiveMateField({ featureId: 'm1', field: 'ref_a' }) })
    expect(useSectionStore.getState().picking).toBe(false)
  })

  it('disarms when the card goes away', () => {
    useSectionStore.setState({ enabled: true })
    const { unmount } = render(<AssemblySectionPanel />)
    fireEvent.click(screen.getByText('(pick face or plane)'))
    unmount()
    expect(useSectionStore.getState().picking).toBe(false)
  })
})

describe('SectionPanel offset', () => {
  it('commits a typed value on blur', () => {
    useSectionStore.setState({ enabled: true })
    render(<SectionPanel />)

    fireEvent.focus(offsetBox())
    fireEvent.change(offsetBox(), { target: { value: '12.5' } })
    fireEvent.blur(offsetBox())
    expect(useSectionStore.getState().offset).toBe(12.5)
  })

  it('evaluates an expression', () => {
    useSectionStore.setState({ enabled: true })
    render(<SectionPanel />)

    fireEvent.focus(offsetBox())
    fireEvent.change(offsetBox(), { target: { value: '10/4' } })
    fireEvent.blur(offsetBox())
    expect(useSectionStore.getState().offset).toBe(2.5)
  })

  it('steps by exactly one per wheel notch', () => {
    useSectionStore.setState({ enabled: true, offset: 2.5 })
    render(<SectionPanel />)

    fireEvent.wheel(offsetBox(), { deltaY: -1 })
    expect(useSectionStore.getState().offset).toBe(3.5)
    fireEvent.wheel(offsetBox(), { deltaY: 1 })
    expect(useSectionStore.getState().offset).toBe(2.5)
  })

  it('refuses text it cannot evaluate and keeps the offset', () => {
    useSectionStore.setState({ enabled: true, offset: 4 })
    render(<SectionPanel />)

    fireEvent.focus(offsetBox())
    fireEvent.change(offsetBox(), { target: { value: 'abc' } })
    expect(offsetBox().title).toContain('cannot evaluate')
    expect(offsetBox()).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.blur(offsetBox())
    expect(useSectionStore.getState().offset).toBe(4)
  })

  it('accepts a negative offset', () => {
    useSectionStore.setState({ enabled: true })
    render(<SectionPanel />)

    fireEvent.focus(offsetBox())
    fireEvent.change(offsetBox(), { target: { value: '-3' } })
    fireEvent.blur(offsetBox())
    expect(useSectionStore.getState().offset).toBe(-3)
  })

  it('shows the document unit and spells it in the accessible name', () => {
    useSectionStore.setState({ enabled: true })
    render(<SectionPanel lengthUnit="inch" />)

    expect(screen.getByRole('textbox', { name: 'Section offset, inches' })).toBeInTheDocument()
    expect(screen.getByText('in')).toBeInTheDocument()
  })
})

describe('SectionPanel tilt', () => {
  it('reads and writes the tilt in degrees', () => {
    useSectionStore.setState({ enabled: true, tilt: { pitch: 30 * DEG, yaw: -12.5 * DEG } })
    render(<SectionPanel />)

    expect(pitchBox().value).toBe('30')
    expect(yawBox().value).toBe('-12.5')

    fireEvent.focus(pitchBox())
    fireEvent.change(pitchBox(), { target: { value: '15' } })
    fireEvent.blur(pitchBox())
    expect(useSectionStore.getState().tilt.pitch).toBeCloseTo(15 * DEG, 12)

    fireEvent.focus(yawBox())
    fireEvent.change(yawBox(), { target: { value: '-10/2' } })
    fireEvent.blur(yawBox())
    expect(useSectionStore.getState().tilt.yaw).toBeCloseTo(-5 * DEG, 12)
  })

  it('clamps a typed tilt to the same 85 degree limit the drag uses', () => {
    useSectionStore.setState({ enabled: true })
    render(<SectionPanel />)

    fireEvent.focus(pitchBox())
    fireEvent.change(pitchBox(), { target: { value: '120' } })
    fireEvent.blur(pitchBox())

    expect(useSectionStore.getState().tilt.pitch).toBeCloseTo(85 * DEG, 10)
    expect(pitchBox().value).toBe('85')
  })

  it.each([
    { name: 'Reset pitch', box: pitchBox, left: { pitch: 0, yaw: 0.2 } },
    { name: 'Reset yaw', box: yawBox, left: { pitch: 0.4, yaw: 0 } },
  ])('$name sits in its field, zeroes that angle only and is disabled at 0', ({ name, box, left }) => {
    useSectionStore.setState({ enabled: true, tilt: { pitch: 0.4, yaw: 0.2 } })
    render(<SectionPanel />)
    const button = screen.getByRole('button', { name })
    expect(button.parentElement).toBe(box().parentElement)
    expect(button).toBeEnabled()
    // Momentary: it changes the value and has no state of its own to show.
    expect(button).not.toHaveAttribute('aria-pressed')

    fireEvent.click(button)
    expect(useSectionStore.getState().tilt).toEqual(left)
    expect(box().value).toBe('0')
    expect(button).toBeDisabled()
  })
})

describe('SectionPanel reverse', () => {
  const offsetButton = () => screen.getByRole('button', { name: 'Reverse direction' })
  const bottomSwitch = () => screen.getByRole('switch', { name: 'Reverse direction' })
  const expectFlipped = (flipped: boolean) => {
    expect(useSectionStore.getState().flipped).toBe(flipped)
    expect(offsetButton()).toHaveAttribute('aria-pressed', String(flipped))
    expect(bottomSwitch()).toHaveAttribute('aria-checked', String(flipped))
  }

  it('shows one kept side in the Offset field and the switch, whichever was used', () => {
    useSectionStore.setState({ enabled: true })
    render(<SectionPanel />)
    expect(offsetButton().parentElement).toBe(offsetBox().parentElement)
    expectFlipped(false)

    fireEvent.click(offsetButton())
    expectFlipped(true)
    fireEvent.click(bottomSwitch())
    expectFlipped(false)
    fireEvent.click(bottomSwitch())
    expectFlipped(true)
    fireEvent.click(offsetButton())
    expectFlipped(false)
  })

  it.each([12.5, -3])('never moves the plane from the Offset field, at offset %d', offset => {
    const pose = { plane: { kind: 'builtin', id: 'top' }, offset, tilt: { pitch: 0.4, yaw: -0.2 } } as const
    useSectionStore.setState({ enabled: true, ...pose })
    render(<SectionPanel />)

    for (const flipped of [true, false]) {
      fireEvent.click(offsetButton())
      expectFlipped(flipped)
      expect(useSectionStore.getState()).toMatchObject(pose)
      expect(offsetBox().value).toBe(String(offset))
    }
  })
})

describe('SectionPanel plane track', () => {
  it('puts one shared sliding thumb first on the plane track, hidden from assistive tech', () => {
    useSectionStore.setState({ enabled: true })
    render(<SectionPanel />)

    const track = screen.getByRole('group', { name: 'Section plane' })
    expect(track).toHaveClass('segment-track')
    const thumbs = [...track.children].filter(child => child.classList.contains('segment-thumb'))
    expect(thumbs).toHaveLength(1)
    expect(track.firstElementChild).toBe(thumbs[0])
    expect(thumbs[0]).toHaveAttribute('aria-hidden', 'true')
    expect(track.querySelectorAll('.feature-field-tab')).toHaveLength(3)
    expect(track.querySelectorAll('button')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Front' })).toHaveClass('segment-item')
  })
})
