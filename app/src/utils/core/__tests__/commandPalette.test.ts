// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import {
  filterPaletteEntries,
  isPaletteOpenerTarget,
  paletteEntries,
  type PaletteEntry,
} from '@/utils/core/commandPalette'
import {
  Field,
  noParams,
  objectParams,
  valueParam,
  type CommandContext,
  type CommandDialogKey,
  type ErasedCommandSpec,
} from '@/utils/core/commandSpec'
import type { CommandName } from '@/utils/core/commandNames'
import { okResult } from '@/session/result'
import { PART_COMMAND_SPECS } from '@/session/partCommandSpecs'
import { ASSEMBLY_COMMAND_SPECS } from '@/session/assemblyCommandSpecs'
import { DRAWING_COMMAND_SPECS } from '@/session/drawingCommandSpecs'
import { isEditableTarget } from '@/hooks/commandRegistry'

interface TestContext extends CommandContext {
  editor: 'part'
}

function spec(
  id: string,
  overrides: Partial<ErasedCommandSpec<TestContext>> = {},
): ErasedCommandSpec<TestContext> {
  return {
    id: id as CommandName,
    label: id,
    category: 'edit',
    params: noParams(),
    enabled: () => true,
    run: () => okResult(),
    undoable: false,
    ...overrides,
  }
}

const allTrue = (specs: readonly { id: CommandName }[]) =>
  new Map<CommandName, true | string>(specs.map(item => [item.id, true]))

function verdictMap(verdicts: Record<string, true | string>): Map<CommandName, true | string> {
  return new Map(Object.entries(verdicts).map(([id, verdict]) => [id as CommandName, verdict]))
}

const adapters: Partial<Record<CommandDialogKey, () => void>> = {
  fillet: () => {},
  pattern: () => {},
  offset: () => {},
}

function entry(overrides: Omit<Partial<PaletteEntry>, 'id'> & { id: string }): PaletteEntry {
  const { id, ...rest } = overrides
  return {
    ...rest,
    id: id as CommandName,
    label: rest.label ?? id,
    category: rest.category ?? 'edit',
    verdict: rest.verdict ?? true,
  }
}

describe('paletteEntries', () => {
  it('keeps no-payload specs and dialog-keyed specs with a supplied adapter', () => {
    const entries = paletteEntries(
      [
        spec('undo'),
        spec('redo', { params: objectParams({}) }),
        spec('delete_part', { params: valueParam(Field.string()) }),
        spec('fillet_corners', {
          dialog: 'fillet',
          params: objectParams({ radius: Field.number() }),
        }),
        spec('apply_offset', {
          dialog: 'offset',
          params: objectParams({ distance: Field.number() }),
        }),
      ],
      verdictMap({ undo: true, fillet_corners: true }),
      { fillet: () => {} },
    )

    expect(entries.map(item => item.id)).toEqual(['undo', 'fillet_corners'])
    expect(entries[1].dialog).toBe('fillet')
  })

  it('excludes a dialog-keyed spec whose adapter is absent, even with no payload', () => {
    const entries = paletteEntries(
      [
        spec('fillet_corners', {
          dialog: 'fillet',
          params: objectParams({ radius: Field.number() }),
        }),
        spec('legacy_dialog', { dialog: 'offset', params: noParams() }),
      ],
      verdictMap({ fillet_corners: true, legacy_dialog: true }),
      {},
    )
    expect(entries).toEqual([])
  })

  it('excludes objectParams({}) and field-carrying specs without a dialog key', () => {
    const entries = paletteEntries(
      [
        spec('object_empty', { params: objectParams({}) }),
        spec('freeze_projection', { params: objectParams({ mode: Field.string() }) }),
        spec('plain'),
      ],
      verdictMap({ object_empty: true, freeze_projection: true, plain: true }),
      adapters,
    )
    expect(entries.map(item => item.id)).toEqual(['plain'])
  })

  it('keeps disabled entries with their reason and metadata from the verdict map', () => {
    const entries = paletteEntries(
      [
        spec('undo', {
          label: 'Undo',
          shortcut: 'ctrl+z',
          category: 'edit',
          description: 'Take back the last step',
          enabled: () => true,
        }),
      ],
      verdictMap({ undo: 'nothing to undo' }),
      {},
    )
    expect(entries).toEqual([
      {
        id: 'undo',
        label: 'Undo',
        shortcut: 'ctrl+z',
        category: 'edit',
        description: 'Take back the last step',
        verdict: 'nothing to undo',
      },
    ])
  })

  it('reads verdicts from a plain record as well as a map', () => {
    const entries = paletteEntries(
      [spec('undo'), spec('redo')],
      { undo: true, redo: 'nothing to redo' },
      {},
    )
    expect(entries.map(item => [item.id, item.verdict])).toEqual([
      ['undo', true],
      ['redo', 'nothing to redo'],
    ])
  })

  it('lists every no-payload part command and the three dialog commands', () => {
    const entries = paletteEntries(PART_COMMAND_SPECS, allTrue(PART_COMMAND_SPECS), adapters)
    const ids = entries.map(item => item.id)
    expect(ids).toHaveLength(71)
    expect(ids).toContain('undo')
    expect(ids).toContain('add_extrude')
    expect(ids).toContain('fillet_corners')
    expect(ids).toContain('pattern_entities')
    expect(ids).toContain('apply_offset')
    expect(ids).not.toContain('freeze_projection')
  })

  it('excludes assembly subject commands and keeps the no-payload inserts and mates', () => {
    const entries = paletteEntries(ASSEMBLY_COMMAND_SPECS, allTrue(ASSEMBLY_COMMAND_SPECS), {})
    const ids = entries.map(item => item.id)
    expect(ids).toHaveLength(16)
    expect(ids).toContain('undo')
    expect(ids).toContain('insert_part_instance')
    expect(ids).toContain('export_assembly')
    expect(ids).toContain('insert_mate_fixed')
    for (const excluded of [
      'add_part',
      'duplicate_part',
      'delete_part',
      'set_part_visible',
      'set_part_position',
      'update_mate',
      'rename_mate',
      'reorder_part',
    ]) {
      expect(ids, excluded).not.toContain(excluded)
    }
  })

  it('excludes drawing placement commands and keeps the gesture starters and sheet actions', () => {
    const entries = paletteEntries(DRAWING_COMMAND_SPECS, allTrue(DRAWING_COMMAND_SPECS), {})
    const ids = entries.map(item => item.id)
    expect(ids).toHaveLength(14)
    expect(ids).toContain('start_projected_view')
    expect(ids).toContain('start_note')
    expect(ids).toContain('start_text')
    expect(ids).toContain('add_sheet')
    expect(ids).toContain('fit_sheet')
    for (const excluded of [
      'add_base_view',
      'add_projected_view',
      'add_note',
      'add_text',
      'export_svg',
    ]) {
      expect(ids, excluded).not.toContain(excluded)
    }
  })
})

describe('filterPaletteEntries', () => {
  const entries: PaletteEntry[] = [
    entry({ id: 'undo', label: 'Undo', shortcut: 'ctrl+z', category: 'edit', description: 'Take back the last step' }),
    entry({ id: 'add_extrude', label: 'Add extrude', shortcut: 'e', category: 'features' }),
    entry({ id: 'apply_horizontal', label: 'Apply horizontal', category: 'constraints', description: 'Hold a line level' }),
    entry({ id: 'set_tool_line', label: 'Line tool', shortcut: 'l', category: 'tools' }),
  ]

  it('returns every entry in spec order for an empty or whitespace query', () => {
    expect(filterPaletteEntries(entries, '')).toEqual(entries)
    expect(filterPaletteEntries(entries, '   ')).toEqual(entries)
    expect(filterPaletteEntries(entries, '')).not.toBe(entries)
  })

  it('matches label, id, shortcut, category and description case-insensitively', () => {
    expect(filterPaletteEntries(entries, 'UNDO').map(item => item.id)).toEqual(['undo'])
    expect(filterPaletteEntries(entries, 'extrude').map(item => item.id)).toEqual(['add_extrude'])
    expect(filterPaletteEntries(entries, 'CTRL').map(item => item.id)).toEqual(['undo'])
    expect(filterPaletteEntries(entries, 'constraints').map(item => item.id)).toEqual(['apply_horizontal'])
    expect(filterPaletteEntries(entries, 'level').map(item => item.id)).toEqual(['apply_horizontal'])
  })

  it('requires every whitespace token to match at least one field', () => {
    expect(filterPaletteEntries(entries, 'take step').map(item => item.id)).toEqual(['undo'])
    expect(filterPaletteEntries(entries, 'line tools').map(item => item.id)).toEqual(['set_tool_line'])
    expect(filterPaletteEntries(entries, 'undo line')).toEqual([])
  })

  it('ranks label prefix, label substring, id or shortcut, then category or description', () => {
    const ranked: PaletteEntry[] = [
      entry({ id: 'make_a_pattern', label: 'Make a pattern' }),
      entry({ id: 'pattern_slice', label: 'Pattern slice' }),
      entry({ id: 'pattern_do', label: 'Do thing' }),
      entry({ id: 'unrelated', label: 'Unrelated', description: 'has pattern inside' }),
      entry({ id: 'another', label: 'Another pattern' }),
    ]
    expect(filterPaletteEntries(ranked, 'pattern').map(item => item.id)).toEqual([
      'pattern_slice',
      'make_a_pattern',
      'another',
      'pattern_do',
      'unrelated',
    ])
  })

  it('keeps spec order among entries of the same rank', () => {
    const sameRank: PaletteEntry[] = [
      entry({ id: 'first', label: 'One match' }),
      entry({ id: 'second', label: 'Two match' }),
      entry({ id: 'third', label: 'Three match' }),
    ]
    expect(filterPaletteEntries(sameRank, 'match').map(item => item.id)).toEqual(['first', 'second', 'third'])
  })

  it('does not match disabled entries out of the list when the query matches', () => {
    const disabled = [entry({ id: 'undo', label: 'Undo', verdict: 'nothing to undo' })]
    const filtered = filterPaletteEntries(disabled, 'undo')
    expect(filtered).toHaveLength(1)
    expect(filtered[0].verdict).toBe('nothing to undo')
  })
})

describe('isPaletteOpenerTarget', () => {
  afterEach(() => { document.body.innerHTML = '' })

  function element(html: string): Element {
    document.body.innerHTML = html
    return document.body.firstElementChild!
  }

  it('accepts document.body and plain elements', () => {
    expect(isPaletteOpenerTarget(document.body)).toBe(true)
    expect(isPaletteOpenerTarget(element('<div><span>plain</span></div>'))).toBe(true)
    const child = element('<div><span>plain</span></div>').firstElementChild
    expect(isPaletteOpenerTarget(child)).toBe(true)
  })

  it('refuses editable targets and their contenteditable descendants', () => {
    expect(isPaletteOpenerTarget(element('<input />'))).toBe(false)
    expect(isPaletteOpenerTarget(element('<textarea></textarea>'))).toBe(false)
    expect(isPaletteOpenerTarget(element('<select></select>'))).toBe(false)
    const editable = element('<div contenteditable="true"><span>text</span></div>')
    expect(isPaletteOpenerTarget(editable)).toBe(false)
    expect(isPaletteOpenerTarget(editable.firstElementChild)).toBe(false)
  })

  it('refuses buttons, links, list items and focusable children inside them', () => {
    const button = element('<button><span>Press</span></button>')
    expect(isPaletteOpenerTarget(button)).toBe(false)
    expect(isPaletteOpenerTarget(button.firstElementChild)).toBe(false)
    const link = element('<a href="#"><span>Go</span></a>')
    expect(isPaletteOpenerTarget(link)).toBe(false)
    expect(isPaletteOpenerTarget(link.firstElementChild)).toBe(false)
    const item = element('<ul><li><span>Row</span></li></ul>').firstElementChild!
    expect(isPaletteOpenerTarget(item)).toBe(false)
    expect(isPaletteOpenerTarget(item.firstElementChild)).toBe(false)
  })

  it('refuses every interactive role through an ancestor walk', () => {
    const roles = [
      'button',
      'menuitem',
      'option',
      'combobox',
      'switch',
      'tab',
      'slider',
      'listbox',
    ]
    for (const role of roles) {
      const control = element(`<div role="${role}"><span>child</span></div>`)
      expect(isPaletteOpenerTarget(control), role).toBe(false)
      expect(isPaletteOpenerTarget(control.firstElementChild), `${role} child`).toBe(false)
    }
  })

  it('is separate from isEditableTarget', () => {
    const button = element('<button>Press</button>')
    expect(isEditableTarget({ target: button })).toBe(false)
    expect(isPaletteOpenerTarget(button)).toBe(false)
    const plain = element('<div>plain</div>')
    expect(isEditableTarget({ target: plain })).toBe(false)
    expect(isPaletteOpenerTarget(plain)).toBe(true)
  })
})
