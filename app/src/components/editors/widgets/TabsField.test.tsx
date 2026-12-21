import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import { TabsField } from './TabsField'
import type { SelectFieldDef } from './fieldTypes'

const field: SelectFieldDef = {
  type: 'select', key: 'subject', label: 'Subject', default: 'body',
  presentation: 'tabs',
  options: [{ value: 'body', label: 'Body' }, { value: 'feature', label: 'Feature' }],
}

const valueField: SelectFieldDef = {
  type: 'select', key: 'operation', label: 'Operation', default: 'add',
  presentation: 'segmented',
  options: [
    { value: 'add', label: 'Add' },
    { value: 'cut', label: 'Cut' },
    { value: 'new', label: 'New' },
  ],
}

const valueProps = {
  field: valueField,
  fid: 'f1',
  value: 'add',
  data: { operation: 'add' },
  mutationType: 'set_extrude_field',
}

const baseProps = {
  field,
  fid: 'f1',
  value: 'body',
  data: { subject: 'body' },
  mutationType: 'set_test_field',
}

describe('TabsFieldWidget', () => {
  it('renders one tab per option', () => {
    render(<TabsField {...baseProps} onMutation={vi.fn()} />)
    expect(screen.getAllByRole('tab')).toHaveLength(2)
  })

  it('marks the active tab aria-selected', () => {
    render(<TabsField {...baseProps} onMutation={vi.fn()} />)
    expect(screen.getByRole('tab', { name: 'Body' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: 'Feature' })).toHaveAttribute('aria-selected', 'false')
  })

  it('dispatches the same mutation on click', () => {
    const onMutation = vi.fn()
    render(<TabsField {...baseProps} onMutation={onMutation} />)
    fireEvent.click(screen.getByRole('tab', { name: 'Feature' }))
    expect(onMutation).toHaveBeenCalledWith({ type: 'set_test_field', featureId: 'f1', field: 'subject', value: 'feature' })
  })

  it('does not dispatch when clicking the active tab', () => {
    const onMutation = vi.fn()
    render(<TabsField {...baseProps} onMutation={onMutation} />)
    fireEvent.click(screen.getByRole('tab', { name: 'Body' }))
    expect(onMutation).not.toHaveBeenCalled()
  })

  it('moves and selects with arrow keys', () => {
    const onMutation = vi.fn()
    render(<TabsField {...baseProps} onMutation={onMutation} />)
    const part = screen.getByRole('tab', { name: 'Body' })
    part.focus()
    fireEvent.keyDown(part, { key: 'ArrowRight' })
    expect(onMutation).toHaveBeenCalledWith({ type: 'set_test_field', featureId: 'f1', field: 'subject', value: 'feature' })
  })

  it('Home and End move and select', () => {
    const onMutation = vi.fn()
    const props = { ...baseProps, value: 'feature', data: { subject: 'feature' } }
    render(<TabsField {...props} onMutation={onMutation} />)
    const feature = screen.getByRole('tab', { name: 'Feature' })
    feature.focus()
    fireEvent.keyDown(feature, { key: 'Home' })
    expect(onMutation).toHaveBeenCalledWith({ type: 'set_test_field', featureId: 'f1', field: 'subject', value: 'body' })
  })

  it('renders the field hint below the tabs', () => {
    const hintField = { ...field, hint: 'Above 90 degrees measures to the skin tangent.' }
    render(<TabsField {...baseProps} field={hintField} onMutation={vi.fn()} />)
    expect(screen.getByText('Above 90 degrees measures to the skin tangent.')).toBeTruthy()
  })

  it('stops click and key events from bubbling', () => {
    const onClick = vi.fn()
    const onKeyDown = vi.fn()
    render(
      <div onClick={onClick} onKeyDown={onKeyDown}>
        <TabsField {...baseProps} onMutation={vi.fn()} />
      </div>,
    )
    const tab = screen.getByRole('tab', { name: 'Feature' })
    fireEvent.click(tab)
    fireEvent.keyDown(tab, { key: 'ArrowRight' })
    expect(onClick).not.toHaveBeenCalled()
    expect(onKeyDown).not.toHaveBeenCalled()
  })

  it('stays a tablist with no label column', () => {
    // The plain form is a mode switch: its track stands alone and is named by
    // the tablist, so no label text is drawn beside it.
    render(<TabsField {...baseProps} onMutation={vi.fn()} />)
    expect(screen.getByRole('tablist', { name: 'Subject' })).toBeInTheDocument()
    expect(screen.queryByRole('group')).toBeNull()
    expect(screen.queryByText('Subject')).toBeNull()
  })

  it('puts one shared sliding thumb first on the track, hidden from assistive tech', () => {
    render(<TabsField {...baseProps} onMutation={vi.fn()} />)
    const track = screen.getByRole('tablist', { name: 'Subject' })
    const thumbs = [...track.children].filter(child => child.classList.contains('segment-thumb'))
    expect(thumbs).toHaveLength(1)
    expect(track.firstElementChild).toBe(thumbs[0])
    expect(thumbs[0]).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getAllByRole('tab')).toHaveLength(2)
  })
})

describe('TabsFieldWidget labelled value row', () => {
  it('renders the label and a named group of pressed buttons', () => {
    render(<TabsField {...valueProps} onMutation={vi.fn()} />)
    expect(screen.getByText('Operation')).toBeInTheDocument()
    const group = screen.getByRole('group', { name: 'Operation' })
    expect(within(group).getAllByRole('button')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Add' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Cut' })).toHaveAttribute('aria-pressed', 'false')
    // A value choice is not a tab strip, so it carries no tab roles.
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(screen.queryByRole('tab')).toBeNull()
  })

  it('wears the value track class inside a field row', () => {
    render(<TabsField {...valueProps} onMutation={vi.fn()} />)
    const track = screen.getByRole('group', { name: 'Operation' })
    expect(track).toHaveClass('segment-track', 'feature-field-tabs', 'feature-field-tabs--value')
    expect(track.parentElement).toHaveClass('feature-field-row')
    const thumbs = [...track.children].filter(child => child.classList.contains('segment-thumb'))
    expect(thumbs).toHaveLength(1)
    expect(track.firstElementChild).toBe(thumbs[0])
    expect(thumbs[0]).toHaveAttribute('aria-hidden', 'true')
  })

  it('names the group through the visible label with a stable id', () => {
    // A generated id would differ between two mounts of the same panel, which
    // the edit panel's markup pinning cannot tolerate; the keys make it stable.
    render(<TabsField {...valueProps} onMutation={vi.fn()} />)
    const group = screen.getByRole('group', { name: 'Operation' })
    const label = screen.getByText('Operation')
    expect(label.id).toBe('feature-field-label-f1-operation')
    expect(group).toHaveAttribute('aria-labelledby', label.id)
  })

  it('dispatches the same mutation on click', () => {
    const onMutation = vi.fn()
    render(<TabsField {...valueProps} onMutation={onMutation} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cut' }))
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_extrude_field', featureId: 'f1', field: 'operation', value: 'cut',
    })
  })

  it('does not dispatch when clicking the pressed button', () => {
    const onMutation = vi.fn()
    render(<TabsField {...valueProps} onMutation={onMutation} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(onMutation).not.toHaveBeenCalled()
  })

  it('moves and selects with arrow keys', () => {
    const onMutation = vi.fn()
    render(<TabsField {...valueProps} onMutation={onMutation} />)
    const add = screen.getByRole('button', { name: 'Add' })
    add.focus()
    fireEvent.keyDown(add, { key: 'ArrowRight' })
    expect(onMutation).toHaveBeenCalledWith({
      type: 'set_extrude_field', featureId: 'f1', field: 'operation', value: 'cut',
    })
  })

  it('puts an option title on its button and leaves options without one untitled', () => {
    const titledField: SelectFieldDef = {
      ...valueField,
      options: [
        { value: 'add', label: 'Add', title: 'Add material' },
        { value: 'cut', label: 'Cut' },
        { value: 'new', label: 'New' },
      ],
    }
    render(<TabsField {...valueProps} field={titledField} onMutation={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Add' })).toHaveAttribute('title', 'Add material')
    expect(screen.getByRole('button', { name: 'Cut' })).not.toHaveAttribute('title')
  })
})
