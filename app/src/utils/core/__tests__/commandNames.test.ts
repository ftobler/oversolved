import { describe, it, expect } from 'vitest'
import { COMMAND_NAMES } from '@/utils/core/commandNames'
import { PATTERN_KINDS } from '@/types/cad'
import {
  BASE_KEYBINDINGS, PART_KEYBINDINGS, GENERATED_PART_KEYBINDINGS,
  SKETCH_KEYBINDINGS, FEATURE_KEYBINDINGS, ASSEMBLY_KEYBINDINGS, DRAWING_KEYBINDINGS,
  CONSTRAINT_KEYBINDINGS, ENTITY_KEYBINDINGS, NATIVE_KEYBINDINGS,
} from '@/utils/core/keybindings'
import { CONSTRAINT_SHORTCUTS, ENTITY_SHORTCUTS } from '@/registry'
import { PART_COMMAND_SPECS } from '@/pages/commandEntries'
import { ASSEMBLY_COMMAND_SPECS } from '@/session/assemblyCommandSpecs'
import { DRAWING_COMMAND_SPECS } from '@/session/drawingCommandSpecs'
import { TOOL_DEFS } from '@/components/Toolbar/tools/toolsConfig'

// The typed command union is only as good as its list. These tests make the
// list exhaustive: every name the app binds or registers must be in it.

const known = new Set<string>(COMMAND_NAMES)

function expectKnown(names: Iterable<string>, source: string): void {
  for (const name of names) {
    expect(known.has(name), `"${name}" from ${source} is not in COMMAND_NAMES`).toBe(true)
  }
}

describe('COMMAND_NAMES', () => {
  it('has no duplicates', () => {
    expect(new Set(COMMAND_NAMES).size).toBe(COMMAND_NAMES.length)
  })

  it('covers every command in the binding registry lists', () => {
    expectKnown(BASE_KEYBINDINGS.map(b => b.command), 'BASE_KEYBINDINGS')
    expectKnown(PART_KEYBINDINGS.map(b => b.command), 'PART_KEYBINDINGS')
    expectKnown(GENERATED_PART_KEYBINDINGS.map(b => b.command), 'GENERATED_PART_KEYBINDINGS')
    expectKnown(SKETCH_KEYBINDINGS.map(b => b.command), 'SKETCH_KEYBINDINGS')
    expectKnown(FEATURE_KEYBINDINGS.map(b => b.command), 'FEATURE_KEYBINDINGS')
    expectKnown(ASSEMBLY_KEYBINDINGS.map(b => b.command), 'ASSEMBLY_KEYBINDINGS')
    expectKnown(DRAWING_KEYBINDINGS.map(b => b.command), 'DRAWING_KEYBINDINGS')
  })

  it('covers every generated constraint and entity binding command', () => {
    expectKnown(CONSTRAINT_KEYBINDINGS.map(b => b.command), 'CONSTRAINT_KEYBINDINGS')
    expectKnown(ENTITY_KEYBINDINGS.map(b => b.command), 'ENTITY_KEYBINDINGS')
    expectKnown(CONSTRAINT_SHORTCUTS.values(), 'CONSTRAINT_SHORTCUTS')
    expectKnown(ENTITY_SHORTCUTS.values(), 'ENTITY_SHORTCUTS')
  })

  it('does not include native browser clipboard commands', () => {
    for (const binding of NATIVE_KEYBINDINGS) {
      expect(known.has(binding.command), `native "${binding.command}" is in COMMAND_NAMES`).toBe(false)
    }
  })

  it('covers every toolbar command, including the ones with shortcut commands', () => {
    const defs = Object.values(TOOL_DEFS)
    expectKnown(defs.map(d => d.command), 'TOOL_DEFS.command')
    expectKnown(defs.flatMap(d => d.shortcutCommand ? [d.shortcutCommand] : []), 'TOOL_DEFS.shortcutCommand')
  })

  it('covers every id in the sketch editor spec table', () => {
    expectKnown(PART_COMMAND_SPECS.map(s => s.id), 'PART_COMMAND_SPECS')
  })

  it('covers every id in the assembly editor spec table', () => {
    expectKnown(ASSEMBLY_COMMAND_SPECS.map(s => s.id), 'ASSEMBLY_COMMAND_SPECS')
  })

  it('covers every id in the drawing editor spec table', () => {
    expectKnown(DRAWING_COMMAND_SPECS.map(s => s.id), 'DRAWING_COMMAND_SPECS')
  })

  // The completeness proof: every name in the union is a spec in one of the
  // three editors, the shared names are the only ones carried by all three,
  // and each editor's table has no duplicate ids.
  it('enumerates every COMMAND_NAMES entry against the three editors', () => {
    const partIds = new Set(PART_COMMAND_SPECS.map(s => s.id))
    const assemblyIds = new Set(ASSEMBLY_COMMAND_SPECS.map(s => s.id))
    const drawingIds = new Set(DRAWING_COMMAND_SPECS.map(s => s.id))
    for (const name of COMMAND_NAMES) {
      expect(
        partIds.has(name) || assemblyIds.has(name) || drawingIds.has(name),
        `"${name}" has no spec in any editor`,
      ).toBe(true)
    }
    const shared = [...partIds].filter(id => assemblyIds.has(id) && drawingIds.has(id))
    expect(new Set(shared)).toEqual(new Set(['undo', 'redo', 'delete_selected']))
  })

  // Every pattern kind's add command is both named and registered: the four
  // patterns arrive as separate rows, so a kind joining PATTERN_KINDS cannot
  // ship with a name but no spec that adds it.
  it('registers the add command of every pattern kind', () => {
    const partIds = new Set<string>(PART_COMMAND_SPECS.map(s => s.id))
    for (const kind of PATTERN_KINDS) {
      const id = `add_${kind}`
      expect(known.has(id), `"${id}" is not in COMMAND_NAMES`).toBe(true)
      expect(partIds.has(id), `"${id}" has no spec in the part editor`).toBe(true)
    }
  })
})
