import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render } from '@testing-library/react'
import { AssemblyTree } from '@/components/layout/AssemblyTree'
import { DOCUMENT_KIND_ICONS } from '@/utils/documentKindIcons'
import { iconMaskSrc } from '@/components/shared/iconMask'
import type { PartInstance } from '@/types/cad'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'
import { instanceLabel } from '@/utils/instanceLabel'

function instance(handle: string, docId: string): PartInstance {
  return { handle, doc_id: docId, doc_rev: 0, transform: { ...IDENTITY_TRANSFORM }, visible: true }
}

const instances = [instance('sub', 'asm-sub'), instance('bracket', 'part-b')]
const docNames = { 'asm-sub': 'Gripper', 'part-b': 'Bracket' }

const noop = () => {}

function renderTree(props: Partial<React.ComponentProps<typeof AssemblyTree>> = {}) {
  const shown = props.instances ?? instances
  return render(
    <AssemblyTree
      instances={shown}
      builtins={[]}
      mates={[]}
      labelFor={handle => instanceLabel(shown, docNames, handle)}
      docKindOf={docId => (docId === 'asm-sub' ? 'assembly' : 'part')}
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

describe('AssemblyTree sub-assemblies', () => {
  it('shows authored ordinals when two rows share one part document', () => {
    const twins = [instance('one', 'part-b'), instance('two', 'part-b')]
    const { container } = renderTree({ instances: twins })
    expect([...container.querySelectorAll('.feature-name')].map(node => node.textContent))
      .toEqual(['Bracket', 'Bracket (2)'])
  })

  it('names missing documents Missing part and numbers them so rows stay distinct', () => {
    const shown = [
      instance('a', 'gone-a'),
      instance('b', 'part-b'),
      instance('c', 'gone-b'),
      instance('d', 'gone-a'),
    ]
    const { container } = renderTree({ instances: shown })
    expect([...container.querySelectorAll('.feature-name')].map(node => node.textContent))
      .toEqual(['Missing part', 'Bracket', 'Missing part (2)', 'Missing part (3)'])
  })

  it("draws a sub-assembly and a part with their kind's icon", () => {
    const { container } = renderTree()
    const rowIcon = (name: string) =>
      iconMaskSrc(rowByName(container, name).querySelector('.feature-icon'))
    expect(rowIcon('Gripper')).toBe(DOCUMENT_KIND_ICONS.assembly)
    expect(rowIcon('Bracket')).toBe(DOCUMENT_KIND_ICONS.part)
  })

  it('gives a sub-assembly row the same buttons as a part row, and no expand button', () => {
    const { container } = renderTree()
    const buttons = (name: string) =>
      [...rowByName(container, name).querySelectorAll('button')].map(button => button.className)
    expect(buttons('Gripper')).toEqual(buttons('Bracket'))
    expect(container.querySelector('[aria-expanded]')).toBeNull()
  })

  it('selects and hides the whole sub-assembly from its row', () => {
    const onSelectPart = vi.fn()
    const onToggleVisible = vi.fn()
    const { container } = renderTree({ onSelectPart, onToggleVisible })
    const row = rowByName(container, 'Gripper')
    fireEvent.click(row)
    expect(onSelectPart).toHaveBeenCalledWith('sub')
    fireEvent.click(row.querySelector('[aria-label="Hide part"]')!)
    expect(onToggleVisible).toHaveBeenCalledWith('sub', false)
  })
})
