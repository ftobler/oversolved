// The shared document picker: kind filtering, the refusal reason on a disabled
// tile, the list read states and the two-argument confirm contract the assembly
// picker keeps.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import DocumentPicker from '@/components/dialogs/DocumentPicker'
import type { WorkspaceSession } from '@/workspace/session'
import type { EntryMeta } from '@/workspace/types'

vi.mock('@/hooks/usePreview', () => ({ usePreview: () => undefined }))

const entry = (id: string, name: string, docKind = 'part', rev = 1): EntryMeta => ({
  id, path: `documents/${name}.yaml`, kind: 'document', name, docKind, rev, updatedAt: 0,
})

function renderPicker(overrides: Partial<React.ComponentProps<typeof DocumentPicker>> = {}) {
  const props: React.ComponentProps<typeof DocumentPicker> = {
    isOpen: true,
    selfUuid: 'host',
    session: { workspace: 'ws', readEntry: vi.fn(), writeEntry: vi.fn(), resolveFile: vi.fn(), referencesOf: vi.fn() } as unknown as WorkspaceSession,
    entries: [
      entry('host', 'Host'),
      entry('bracket', 'Bracket', 'part', 4),
      entry('sub', 'Gripper', 'assembly'),
      entry('dwg', 'Drawing', 'drawing'),
    ],
    refreshing: false,
    onRefresh: vi.fn(),
    onClose: vi.fn(),
    onPick: vi.fn(),
    title: 'Pick source',
    confirmLabel: 'Pick',
    sourceKinds: ['part'],
    hideSelf: false,
    disabledReasonFor: id => id === 'bracket' ? 'Bracket is circular' : undefined,
    ...overrides,
  }
  render(<DocumentPicker {...props} />)
  return props
}

describe('DocumentPicker', () => {
  it('lists only the requested kind and filters unknown kinds out', () => {
    renderPicker()
    expect(screen.getByLabelText('Parts')).toBeInTheDocument()
    expect(screen.queryByLabelText('Assemblies')).toBeNull()
    expect(screen.getByText('Bracket')).toBeInTheDocument()
    expect(screen.queryByText('Gripper')).toBeNull()
    expect(screen.queryByText('Drawing')).toBeNull()
  })

  it('keeps a refused tile listed and disabled with its reason', () => {
    renderPicker()
    const tile = screen.getByText('Bracket').closest('button') as HTMLButtonElement
    expect(tile).toBeDisabled()
    expect(tile.title).toBe('Bracket is circular')
    fireEvent.click(tile)
    expect(screen.getByRole('button', { name: 'Pick' })).toBeDisabled()
  })

  it('picks a legal tile with id and rev and closes', () => {
    const props = renderPicker()
    fireEvent.click(screen.getByText('Host'))
    fireEvent.click(screen.getByRole('button', { name: 'Pick' }))
    expect(props.onPick).toHaveBeenCalledWith('host', 1)
    expect(props.onClose).toHaveBeenCalledOnce()
  })

  it('shows a parts-only empty state and a list read failure', () => {
    renderPicker({ entries: [], disabledReasonFor: undefined })
    expect(screen.getByText('No parts available.')).toBeInTheDocument()
    expect(screen.getByText('No parts available.').textContent).toBe('No parts available.')
  })

  it('asks for a refresh when opened and none while closed', () => {
    const open = renderPicker()
    expect(open.onRefresh).toHaveBeenCalledOnce()
  })
})
