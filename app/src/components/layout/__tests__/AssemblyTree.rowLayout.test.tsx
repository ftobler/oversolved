// The icon column is one shared row grammar: a part editor feature row, the
// assembly's built-in and mate rows, and its part rows all start their title
// with the `.row-icon` column around `.feature-icon`. A sub-assembly row is a part
// row and starts the same way.
import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { AssemblyTree } from '@/components/layout/AssemblyTree'
import type { MateFeature, PartInstance } from '@/types/cad'
import type { AssemblyBuiltinListItem } from '@/utils/assemblyRender'
import { IDENTITY_TRANSFORM } from '@/utils/transform3d'

function instance(handle: string, docId: string): PartInstance {
  return { handle, doc_id: docId, doc_rev: 0, transform: { ...IDENTITY_TRANSFORM }, visible: true }
}

const builtins: AssemblyBuiltinListItem[] = [
  { id: 'AssemblyOrigin', kind: 'origin', label: 'Origin', visible: true },
  { id: 'AssemblyTop', kind: 'plane', label: 'Top', visible: true },
]

const mates: MateFeature[] = [
  {
    id: 'm1',
    mate: {
      kind: 'fixed',
      label: 'Fix 1',
      ref_a: { part: 'p1', anchor: 'a1' },
      ref_b: { part: 'p2', anchor: 'b1' },
    },
  },
]

const noop = () => {}

function renderTree(props: Partial<React.ComponentProps<typeof AssemblyTree>> = {}) {
  return render(
    <AssemblyTree
      instances={[instance('p1', 'part-a'), instance('p2', 'part-b')]}
      builtins={builtins}
      mates={mates}
      labelFor={handle => ({ p1: 'Alpha', p2: 'Beta', sub: 'Gripper' })[handle]}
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
    />,
  )
}

function rowByName(container: HTMLElement, name: string): HTMLElement {
  const span = [...container.querySelectorAll('.feature-name')].find(node => node.textContent === name)
  if (!span) throw new Error(`row not found: ${name}`)
  return span.closest('.feature-item') as HTMLElement
}

function titleOf(row: HTMLElement): HTMLElement {
  return row.querySelector('.feature-item-title') as HTMLElement
}

// The title opens with the icon column: the badge wrapper around the icon.
function leadsWithIcon(title: HTMLElement): boolean {
  const column = title.firstElementChild
  return !!column?.classList.contains('row-icon') && !!column.firstElementChild?.classList.contains('feature-icon')
}

describe('AssemblyTree row icon column', () => {
  it('starts every plain part, builtin and mate title with the icon', () => {
    const { container } = renderTree()
    for (const name of ['Origin', 'Top', 'Alpha', 'Beta', 'Fix 1']) {
      expect(leadsWithIcon(titleOf(rowByName(container, name))), `${name} title`).toBe(true)
    }
  })

  it('keeps a sub-assembly icon in the same column', () => {
    const { container } = renderTree({
      instances: [instance('sub', 'asm-sub'), instance('p2', 'part-b')],
      docKindOf: docId => (docId === 'asm-sub' ? 'assembly' : 'part'),
    })
    expect(leadsWithIcon(titleOf(rowByName(container, 'Gripper')))).toBe(true)
  })
})
