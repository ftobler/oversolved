import { describe, it, expect } from 'vitest'
import {
  buildCommandRows, extractCommandTable, renderCommandTable, replaceCommandTable,
  COMMAND_TABLE_END, COMMAND_TABLE_START,
} from '@/pages/registry/commandRows'
import { PART_COMMAND_SPECS } from '@/pages/commandEntries'
import { ASSEMBLY_COMMAND_SPECS } from '@/session/assemblyCommandSpecs'
import { DRAWING_COMMAND_SPECS } from '@/session/drawingCommandSpecs'
import { COMMAND_NAMES } from '@/utils/core/commandNames'
import {
  assemblyRegistry, drawingRegistry, partRegistry,
} from '@/pages/__tests__/commandFixtures'

// The Registry page is the user-facing contract for commands, exactly as the
// keybindings table is for keys. A row set that misses a spec (or advertises
// one that does not exist) is an advertised lie, so the row set is checked
// against the union field by field.

const rows = buildCommandRows()

describe('buildCommandRows', () => {
  it('every spec has a row and no row is duplicated', () => {
    const ids = rows.map(r => r.id)
    expect(new Set(ids).size).toBe(ids.length)
    const expected = new Set([
      ...PART_COMMAND_SPECS.map(s => s.id),
      ...ASSEMBLY_COMMAND_SPECS.map(s => s.id),
      ...DRAWING_COMMAND_SPECS.map(s => s.id),
    ])
    expect(new Set(ids)).toEqual(expected)
  })

  it('covers exactly the COMMAND_NAMES union', () => {
    expect(new Set(rows.map(r => r.id))).toEqual(new Set(COMMAND_NAMES))
  })

  it('labels every editor that registers a shared name and one editor on the rest', () => {
    const byId = Object.fromEntries(rows.map(r => [r.id, r]))
    expect(byId.undo.editor).toBe('both')
    expect(byId.redo.editor).toBe('both')
    expect(byId.delete_selected.editor).toBe('both')
    expect(byId.cancel_draw.editor).toBe('sketch/part')
    expect(byId.cancel_edit.editor).toBe('assembly/drawing')
    expect(byId.insert_mate_fixed.editor).toBe('assembly')
    expect(byId.apply_offset.editor).toBe('sketch/part')
    expect(byId.add_base_view.editor).toBe('drawing')
    expect(byId.export_svg.editor).toBe('drawing')
  })

  it('every row carries a label and a shortcut string', () => {
    for (const row of rows) {
      expect(row.label.length, `label missing for "${row.id}"`).toBeGreaterThan(0)
      expect(typeof row.shortcut).toBe('string')
    }
  })

  it('mirrors the spec shortcut and undoable flags', () => {
    const byId = Object.fromEntries(rows.map(r => [r.id, r]))
    expect(byId.undo.shortcut).toBe('ctrl+z')
    expect(byId.redo.shortcut).toBe('ctrl+shift+z')
    expect(byId.apply_horizontal.shortcut).toBe('h')
    expect(byId.add_extrude.shortcut).toBe('e')
    expect(byId.apply_offset.shortcut).toBe('')
    expect(byId.undo.undoable).toBe(false)
    expect(byId.add_extrude.undoable).toBe(true)
    expect(byId.insert_mate_fixed.undoable).toBe(true)
  })
})

describe('static tables and registered specs agree', () => {
  const editors = [
    ['part', PART_COMMAND_SPECS, partRegistry()],
    ['assembly', ASSEMBLY_COMMAND_SPECS, assemblyRegistry()],
    ['drawing', DRAWING_COMMAND_SPECS, drawingRegistry()],
  ] as const

  it('registers the static table in order with the same ids, labels, shortcuts and undo flags', () => {
    for (const [editor, table, registry] of editors) {
      const registered = registry.specs()
      expect(registered.map(s => s.id), `${editor} ids`).toEqual(table.map(s => s.id))
      expect(
        registered.map(s => ({
          id: s.id,
          label: s.label,
          shortcut: s.shortcut,
          undoable: s.undoable,
        })),
        `${editor} metadata`,
      ).toEqual(table.map(s => ({
        id: s.id,
        label: s.label,
        shortcut: s.shortcut,
        undoable: s.undoable,
      })))
    }
  })

  it('every row of the docs table comes from a registered spec', () => {
    const registered = new Map(editors.flatMap(([, , registry]) => registry.specs().map(s => [s.id, s])))
    for (const row of rows) {
      const spec = registered.get(row.id as (typeof COMMAND_NAMES)[number])
      expect(spec, row.id).toBeDefined()
      expect(row.shortcut).toBe(spec!.shortcut ?? '')
      expect(row.undoable).toBe(spec!.undoable)
    }
  })
})

describe('docs table block', () => {
  it('renders one markdown row per command between the markers', () => {
    const block = renderCommandTable()
    const part = block.slice(COMMAND_TABLE_START.length, block.length - COMMAND_TABLE_END.length)
    const dataRows = part.split('\n').filter(line => line.startsWith('| `'))
    expect(dataRows).toHaveLength(rows.length)
  })

  it('replace/extract round-trips against a docs body', () => {
    const docs = `intro\n\n${COMMAND_TABLE_START}\nstale\n${COMMAND_TABLE_END}\n\nrest\n`
    const block = renderCommandTable()
    const next = replaceCommandTable(docs, block)
    expect(next).not.toBeNull()
    expect(extractCommandTable(next!)).toBe(block)
    expect(next).toContain('intro')
    expect(next).toContain('rest')
  })

  it('returns null when the markers are missing', () => {
    expect(replaceCommandTable('no table here', 'x')).toBeNull()
    expect(extractCommandTable('no table here')).toBeNull()
  })
})
