// Right-click on an assembly tree row opens the row's own menu. The item lists
// themselves are covered where they are built (utils/assemblyContextMenu); this
// file proves each row kind routes its right-click to that same list, that the
// clicked row is selected the way a left click would select it, and that the
// browser's own menu is suppressed.

import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { AssemblyTree } from '@/components/layout/AssemblyTree'
import type { MateFeature, PartInstance } from '@/types/cad'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import { instanceLabel } from '@/utils/instanceLabel'

function instance(handle: string, docId = `doc-${handle}`, extra: Partial<PartInstance> = {}): PartInstance {
  return { handle, doc_id: docId, doc_rev: 0, transform: { ...IDENTITY_TRANSFORM }, visible: true, ...extra }
}

function mate(id: string, label?: string): MateFeature {
  return {
    id,
    mate: {
      kind: 'fixed',
      ...(label !== undefined && { label }),
      ref_a: { part: 'h1', anchor: 'a1' },
      ref_b: { part: 'h2', anchor: 'a2' },
    },
  }
}

const noop = () => {}

const DOC_NAMES = { 'asm-sub': 'Gripper' }

function renderTree(props: Partial<React.ComponentProps<typeof AssemblyTree>> = {}) {
  const instances = props.instances ?? [instance('h1')]
  return render(
    <AssemblyTree
      instances={instances}
      builtins={[]}
      mates={[]}
      docKindOf={docId => (docId === 'asm-sub' ? 'assembly' : 'part')}
      labelFor={handle => instanceLabel(instances, DOC_NAMES, handle)}
      onOpenPartNewTab={noop}
      onDuplicateInstance={noop}
      onAlignInstance={noop}
      onDeleteInstance={noop}
      onToggleVisible={noop}
      onSetVisible={noop}
      onToggleFixed={noop}
      onToggleBuiltinVisible={noop}
      onEditInstance={noop}
      onCommitInstance={noop}
      onCancelInstance={noop}
      onCommitMate={noop}
      onCancelMate={noop}
      onDeleteMate={noop}
      onRequestRenameMate={noop}
      {...props}
    />
  )
}

function rowByName(container: HTMLElement, name: string): HTMLElement {
  const span = [...container.querySelectorAll('.feature-name')].find(node => node.textContent === name)
  if (!span) throw new Error(`row not found: ${name}`)
  return span.closest('.feature-item') as HTMLElement
}

function openLabels(): string[] {
  return [...document.querySelectorAll('.tile-menu-tile')].map(node => node.getAttribute('aria-label') ?? '')
}

function dotsLabels(container: HTMLElement, ariaLabel: string): string[] {
  fireEvent.click(container.querySelector(`button[aria-label="${ariaLabel}"]`) as HTMLButtonElement)
  const labels = openLabels()
  fireEvent.keyDown(window, { key: 'Escape' })
  return labels
}

describe('AssemblyTree right-click menus', () => {
  it('opens the same items as the part row tridot and suppresses the browser menu', () => {
    const { container } = renderTree()
    const fromDots = dotsLabels(container, 'Part options')
    expect(fromDots).toEqual(['Open in new tab', 'Hide', 'Show all parts', 'Replace part', 'Duplicate', 'Align', 'Fix', 'Delete'])

    const row = rowByName(container, 'Missing part')
    expect(fireEvent.contextMenu(row)).toBe(false)  // preventDefault, no browser menu
    expect(openLabels()).toEqual(fromDots)
  })

  it('opens the mate menu on a mate row', () => {
    const { container } = renderTree({ mates: [mate('m1', 'Fixed 1')] })
    const fromDots = dotsLabels(container, 'Mate options')
    expect(fromDots).toEqual(['Rename', 'Delete'])

    const row = rowByName(container, 'Fixed 1')
    expect(fireEvent.contextMenu(row)).toBe(false)
    expect(openLabels()).toEqual(fromDots)
  })

  it('opens the full part menu on a sub-assembly row, and its tab names the placed instance', () => {
    const onOpenPartNewTab = vi.fn()
    const { container } = renderTree({ instances: [instance('sub', 'asm-sub')], onOpenPartNewTab })
    const fromDots = dotsLabels(container, 'Part options')
    expect(fromDots).toEqual(['Open in new tab', 'Hide', 'Show all parts', 'Replace assembly', 'Duplicate', 'Align', 'Fix', 'Delete'])

    expect(fireEvent.contextMenu(rowByName(container, 'Gripper'))).toBe(false)
    expect(openLabels()).toEqual(fromDots)
    fireEvent.click(document.querySelector('.tile-menu-tile[aria-label="Open in new tab"]')!)
    expect(onOpenPartNewTab).toHaveBeenCalledWith('sub')
  })

  it('right-click selects the clicked part, so the menu acts on the highlighted row', () => {
    const onSelectPart = vi.fn()
    const { container } = renderTree({ onSelectPart })
    fireEvent.contextMenu(rowByName(container, 'Missing part'))
    expect(onSelectPart).toHaveBeenCalledWith('h1')
  })

  it('right-click selects the clicked mate', () => {
    const onSelectMate = vi.fn()
    const { container } = renderTree({ mates: [mate('m1', 'Fixed 1')], onSelectMate })
    fireEvent.contextMenu(rowByName(container, 'Fixed 1'))
    expect(onSelectMate).toHaveBeenCalledWith('m1')
  })

  it('routes Align from the part menu to the clicked handle', () => {
    const onAlignInstance = vi.fn()
    const { container } = renderTree({ onAlignInstance })
    fireEvent.contextMenu(rowByName(container, 'Missing part'))
    const align = [...document.querySelectorAll('.tile-menu-tile')]
      .find(node => node.getAttribute('aria-label') === 'Align') as HTMLButtonElement
    expect(align).toBeTruthy()
    fireEvent.click(align)
    expect(onAlignInstance).toHaveBeenCalledWith('h1')
  })

  it('runs the same handler as the tridot when Fix is chosen from the right-click menu', () => {
    const onToggleFixed = vi.fn()
    const { container } = renderTree({ onToggleFixed })
    fireEvent.contextMenu(rowByName(container, 'Missing part'))
    const fix = [...document.querySelectorAll('.tile-menu-tile')]
      .find(node => node.getAttribute('aria-label') === 'Fix') as HTMLButtonElement
    expect(fix).toBeTruthy()
    fireEvent.click(fix)
    expect(onToggleFixed).toHaveBeenCalledWith('h1', true)
  })
})
