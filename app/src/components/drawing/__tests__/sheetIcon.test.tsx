// @vitest-environment jsdom
//
// A tool and the thing it makes share one icon: Add Sheet, the sheet's tree row
// and the sheet's card all show the drawing document's icon.

import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { DrawingDoc, DrawingFeature } from '@/types/generated/drawing'
import type { DrawingSession } from '@/drawing/session'
import { DrawingToolRow } from '@/pages/DrawingToolbar'
import { DrawingTree } from '@/components/drawing/DrawingTree'
import { DrawingEditPanel } from '@/components/drawing/DrawingEditPanel'
import { iconMaskSrc } from '@/components/shared/iconMask'
import drawingIcon from '@/assets/icons/drawing.svg'

const SHEET: DrawingFeature = {
  kind: 'sheet',
  id: 's1',
  sheet: {
    size: 'A4',
    orientation: 'landscape',
    scale: [1, 1],
    title_block: { title: '', subtitle: '', number: '', revision: '', material: '', tolerances: '', surface_finish: '', drawn_by: '', checked_by: '', approved_by: '' },
  },
}

const DOC: DrawingDoc = { oversolved: 1, kind: 'drawing', features: [SHEET] }

function iconSrcIn(root: Element, selector: string): string | null {
  const icon = root.querySelector<HTMLElement>(selector)
  expect(icon, selector).not.toBeNull()
  return iconMaskSrc(icon!)
}

describe('sheet icon', () => {
  it('is the drawing icon on Add Sheet', () => {
    render(
      <DrawingToolRow
        panelsOpen={false}
        onTogglePanels={vi.fn()}
        onAddSheet={vi.fn()}
        onBaseView={vi.fn()}
        onProjectedView={vi.fn()}
        onSectionView={vi.fn()}
        onDetailView={vi.fn()}
        onLocalCut={vi.fn()}
        onNote={vi.fn()}
        onText={vi.fn()}
        onDimension={vi.fn()}
        onCentreMark={vi.fn()}
        onExportSvg={vi.fn()}
        onFit={vi.fn()}
        canProject
        canSection
        canDetail
        canLocalCut
        canNote
        canDimension
        canCentreMark
      />,
    )
    expect(iconSrcIn(screen.getByRole('button', { name: 'Add Sheet' }), '.icon')).toBe(drawingIcon)
  })

  it('is the drawing icon on the sheet row', () => {
    render(
      <DrawingTree
        doc={DOC}
        statuses={[]}
        selection={[]}
        editingId={null}
        onSelect={vi.fn()}
        onSelectRange={vi.fn()}
        onEdit={vi.fn()}
        onOpenSourceNewTab={vi.fn()}
        onReplaceSource={vi.fn()}
        onDuplicate={vi.fn()}
        onRename={vi.fn()}
        onToggleVisible={vi.fn()}
        onDelete={vi.fn()}
        onReorderSheet={vi.fn()}
        onCommitEdit={vi.fn()}
        onCancelEdit={vi.fn()}
      />,
    )
    expect(iconSrcIn(screen.getByText('Sheet 1').closest('li')!, '.feature-icon')).toBe(drawingIcon)
  })

  it('is the drawing icon on the sheet card', () => {
    const session = {
      execute: vi.fn(() => ({ ok: true })),
      handle: { dimensions: () => [], viewLineOptions: () => [] },
    } as unknown as DrawingSession
    const { container } = render(
      <DrawingEditPanel
        doc={DOC}
        editingId="s1"
        session={session}
        statuses={[]}
        parts={[]}
        nameOf={() => undefined}
        onPickPart={vi.fn()}
        onRename={vi.fn()}
        onCommit={vi.fn()}
        onCancel={vi.fn()}
        reject={vi.fn()}
      />,
    )
    // The card's own icon leads its header, ahead of the action buttons.
    expect(iconSrcIn(container, '.drawing-edit-panel .icon')).toBe(drawingIcon)
  })
})
