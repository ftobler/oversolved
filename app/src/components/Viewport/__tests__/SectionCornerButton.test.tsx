// The way back to the section's controls, and the sign that the model is cut.
import { describe, it, expect, beforeEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { SectionCornerButton } from '@/components/Viewport/SectionCornerButton'
import { DEFAULT_SECTION_STATE, SECTION_SOURCE_GONE_REASON, useSectionStore } from '@/stores/sectionStore'

const button = () => screen.queryByRole('button', { name: 'Edit section' })

beforeEach(() => { useSectionStore.setState({ ...DEFAULT_SECTION_STATE }) })

describe('SectionCornerButton', () => {
  it('stands only while a section is on with its controls hidden', () => {
    render(<SectionCornerButton />)
    expect(button()).toBeNull()
    act(() => useSectionStore.getState().setEnabled(true))
    expect(button()).toBeNull()
    act(() => useSectionStore.getState().closeControls())
    expect(button()).toHaveClass('gizmo-corner-btn')
    expect(button()).toHaveAttribute('data-tip', 'Edit section')
    act(() => useSectionStore.getState().disable(SECTION_SOURCE_GONE_REASON))
    expect(button()).toBeNull()
  })

  it('reopens the controls on one click, at the same place', () => {
    useSectionStore.setState({ enabled: true, controlsOpen: false, offset: 8, flipped: true })
    render(<SectionCornerButton />)
    fireEvent.click(button()!)
    expect(button()).toBeNull()
    expect(useSectionStore.getState()).toMatchObject({ enabled: true, controlsOpen: true, offset: 8, flipped: true })
  })
})
