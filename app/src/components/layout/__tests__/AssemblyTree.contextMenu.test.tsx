// Right-click on an assembly tree row opens the row's own menu. The item lists
// themselves are covered where they are built (utils/assemblyContextMenu); this
// file proves each row kind routes its right-click to that same list, that the
// clicked row is selected the way a left click would select it, and that the
// browser's own menu is suppressed.

import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { AssemblyTree } from '@/components/layout/AssemblyTree'
import type { AssemblyDoc, MateFeature, PartInstance } from '@/types/cad'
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

const childDoc: AssemblyDoc = {
  kind: 'assembly',
  features: [
    { id: 'cf1', kind: 'part_instance', instance: instance('bolt', 'part-bolt') },
  ],
}

const noop = () => {}

const DOC_NAMES = { 'asm-sub': 'Gripper', 'part-bolt': 'Bolt' }

function renderTree(props: Partial<React.ComponentProps<typeof AssemblyTree>> = {}) {
  const instances = props.instances ?? [instance('h1')]
  return render(
    <AssemblyTree
      instances={instances}
      builtins={[]}
      mates={[]}
      subassemblies={{ 'asm-sub': childDoc }}
      docKindOf={docId => (docId === 'asm-sub' ? 'assembly' : 'part')}
      docNames={DOC_NAMES}
      labelFor={handle => instanceLabel(instances, DOC_NAMES, handle)}
      onOpenPartNewTab={noop}
      onDuplicateInstance={noop}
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
    expect(fromDots).toEqual(['Open in new tab', 'Duplicate', 'Hide', 'Show all parts', 'Fix', 'Delete'])

    const row = rowByName(container, 'doc-h1')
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

  it('opens the child menu on a sub-assembly leaf row', () => {
    const props = { instances: [instance('sub', 'asm-sub')] }
    const { container } = renderTree(props)
    fireEvent.click(container.querySelector('[aria-label="Expand Gripper"]') as HTMLButtonElement)

    const fromDots = dotsLabels(container, 'Bolt options')
    expect(fromDots).toEqual(['Open in new tab'])

    const row = rowByName(container, 'Bolt')
    expect(fireEvent.contextMenu(row)).toBe(false)
    expect(openLabels()).toEqual(fromDots)
  })

  it('right-click selects the clicked part, so the menu acts on the highlighted row', () => {
    const onSelectPart = vi.fn()
    const { container } = renderTree({ onSelectPart })
    fireEvent.contextMenu(rowByName(container, 'doc-h1'))
    expect(onSelectPart).toHaveBeenCalledWith('h1')
  })

  it('right-click selects the clicked mate and the clicked child leaf', () => {
    const onSelectMate = vi.fn()
    const onSelectPart = vi.fn()
    const { container } = renderTree({ mates: [mate('m1', 'Fixed 1')], onSelectMate })
    fireEvent.contextMenu(rowByName(container, 'Fixed 1'))
    expect(onSelectMate).toHaveBeenCalledWith('m1')
    fireEvent.keyDown(window, { key: 'Escape' })

    const childRender = renderTree({ instances: [instance('sub', 'asm-sub')], onSelectPart })
    fireEvent.click(childRender.container.querySelector('[aria-label="Expand Gripper"]') as HTMLButtonElement)
    fireEvent.contextMenu(rowByName(childRender.container, 'Bolt'))
    expect(onSelectPart).toHaveBeenCalledWith('sub', 'bolt')
  })

  it('runs the same handler as the tridot when Fix is chosen from the right-click menu', () => {
    const onToggleFixed = vi.fn()
    const { container } = renderTree({ onToggleFixed })
    fireEvent.contextMenu(rowByName(container, 'doc-h1'))
    const fix = [...document.querySelectorAll('.tile-menu-tile')]
      .find(node => node.getAttribute('aria-label') === 'Fix') as HTMLButtonElement
    expect(fix).toBeTruthy()
    fireEvent.click(fix)
    expect(onToggleFixed).toHaveBeenCalledWith('h1', true)
  })
})
