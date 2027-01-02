import { describe, it, expect } from 'vitest'
import { CONSTRAINTS, ENTITIES } from '@/registry'
import {
  BASE_KEYBINDINGS,
  PART_KEYBINDINGS,
  GENERATED_PART_KEYBINDINGS,
  CONSTRAINT_KEYBINDINGS,
  ENTITY_KEYBINDINGS,
  SKETCH_KEYBINDINGS,
  FEATURE_KEYBINDINGS,
  ASSEMBLY_KEYBINDINGS,
  DRAWING_KEYBINDINGS,
  NATIVE_KEYBINDINGS,
  resolveKeybinding,
  shortcutFor,
  keybindingsFor,
  validateKeybindings,
  type Keybinding,
} from '@/utils/core/keybindings'

const ALL_BINDINGS: readonly Keybinding[] = [
  ...BASE_KEYBINDINGS,
  ...PART_KEYBINDINGS,
  ...GENERATED_PART_KEYBINDINGS,
  ...SKETCH_KEYBINDINGS,
  ...FEATURE_KEYBINDINGS,
  ...ASSEMBLY_KEYBINDINGS,
  ...DRAWING_KEYBINDINGS,
]

describe('the base key registry', () => {
  it('maps all 18 former core rows to the base, part and feature scopes', () => {
    const current: readonly [string, string, string][] = [
      ['ctrl+z', 'undo', 'base'],
      ['ctrl+shift+z', 'redo', 'base'],
      ['ctrl+y', 'redo', 'base'],
      ['delete', 'delete_selected', 'base'],
      ['backspace', 'delete_selected', 'base'],
      ['d', 'set_tool_dimension', 'part'],
      ['q', 'toggle_construction', 'part'],
      ['shift+m', 'mirror_entities', 'part'],
      ['shift+f', 'fillet_corners', 'part'],
      ['shift+s', 'set_tool_split', 'part'],
      ['x', 'set_tool_trim', 'part'],
      ['shift+x', 'set_tool_extend', 'part'],
      ['shift+p', 'pattern_entities', 'part'],
      ['y', 'toggle_sketch_plane_visibility', 'part'],
      ['e', 'add_extrude', 'feature'],
      ['p', 'toggle_plane_visibility', 'part'],
      ['f', 'view_home', 'part'],
      ['escape', 'cancel_draw', 'part'],
    ]
    for (const [key, command, scope] of current) {
      const row = ALL_BINDINGS.find(b => b.key === key && b.command === command)
      expect(row, `${key} -> ${command}`).toBeDefined()
      expect(row!.scope, `${key} -> ${command}`).toBe(scope)
    }
  })

  it('every binding has a non-empty key, command, label and description', () => {
    for (const binding of [...ALL_BINDINGS, ...NATIVE_KEYBINDINGS]) {
      expect(binding.key.length, `key missing for "${binding.command}"`).toBeGreaterThan(0)
      expect(binding.command.length, `command missing for "${binding.key}"`).toBeGreaterThan(0)
      expect(binding.label.length, `label missing for "${binding.key}"`).toBeGreaterThan(0)
      expect(binding.description.length, `description missing for "${binding.key}"`).toBeGreaterThan(0)
    }
  })

  it('generates constraint and entity rows from their defs with scope part', () => {
    expect(CONSTRAINT_KEYBINDINGS).toHaveLength(CONSTRAINTS.filter(c => c.shortcut).length)
    expect(ENTITY_KEYBINDINGS).toHaveLength(ENTITIES.filter(e => e.shortcut && e.activeTool).length)
    const equal = GENERATED_PART_KEYBINDINGS.find(b => b.command === 'apply_equal_length')!
    const equalDef = CONSTRAINTS.find(c => c.kind === 'equal_length')!
    expect(equal.key).toBe(equalDef.shortcut)
    expect(equal.label).toBe(`Apply ${equalDef.label}`)
    expect(equal.description).toBe(equalDef.description)
    expect(equal.scope).toBe('part')
    const line = GENERATED_PART_KEYBINDINGS.find(b => b.command === 'set_tool_line')!
    const lineDef = ENTITIES.find(e => e.activeTool === 'line')!
    expect(line.key).toBe(lineDef.shortcut)
    expect(line.label).toBe(`${lineDef.label} tool`)
    expect(line.description).toBe(lineDef.description)
    expect(line.scope).toBe('part')
  })

  it('keeps part-only keys out of assembly and the part command away in drawing', () => {
    const partOnly = ['d', 'q', 'shift+m', 'shift+f', 'shift+s', 'x', 'shift+x', 'shift+p', 'y', 'p']
    for (const key of partOnly) {
      const part = resolveKeybinding(key, 'part', false)
      expect(part, key).toBeDefined()
      expect(resolveKeybinding(key, 'assembly', false), key).toBeUndefined()
      const drawing = resolveKeybinding(key, 'drawing', false)
      if (drawing !== undefined) {
        expect(drawing.command, key).not.toBe(part!.command)
      }
    }
  })

  it('drawing overrides d, p, s, l, n, t, c, f and escape against their part commands', () => {
    const expected: Readonly<Record<string, string>> = {
      d: 'start_dimension',
      p: 'start_projected_view',
      s: 'start_section_view',
      l: 'start_local_cut',
      n: 'start_note',
      t: 'start_text',
      c: 'start_centre_mark',
      f: 'fit_sheet',
      escape: 'cancel_edit',
    }
    for (const [key, command] of Object.entries(expected)) {
      const part = resolveKeybinding(key, 'part', false)
      expect(part, `${key} part`).toBeDefined()
      expect(part!.command, `${key} differs from drawing`).not.toBe(command)
      expect(resolveKeybinding(key, 'drawing', false), `${key} drawing`).toEqual({ command, scope: 'drawing' })
    }
  })

  it('ignores inSketchEdit for assembly and drawing', () => {
    expect(resolveKeybinding('escape', 'assembly', true)).toEqual(resolveKeybinding('escape', 'assembly', false))
    expect(resolveKeybinding('f', 'assembly', true)).toEqual(resolveKeybinding('f', 'assembly', false))
    expect(resolveKeybinding('enter', 'assembly', true)).toBeUndefined()
    expect(resolveKeybinding('enter', 'drawing', true)).toBeUndefined()
    expect(resolveKeybinding('e', 'drawing', false)).toBeUndefined()
    expect(resolveKeybinding('e', 'drawing', true)).toBeUndefined()
  })

  it('maps editor null to the part editor', () => {
    expect(resolveKeybinding('enter', null, true)?.command).toBe('finish_draw')
    expect(resolveKeybinding('e', null, true)?.command).toBe('apply_equal_length')
    expect(resolveKeybinding('e', null, false)?.command).toBe('add_extrude')
    expect(resolveKeybinding('d', null, false)?.command).toBe('set_tool_dimension')
  })

  it('native bindings resolve to nothing in all three editors', () => {
    for (const binding of NATIVE_KEYBINDINGS) {
      for (const editor of ['part', 'assembly', 'drawing'] as const) {
        for (const inSketch of [false, true]) {
          expect(resolveKeybinding(binding.key, editor, inSketch), `${editor} ${binding.key}`).toBeUndefined()
        }
      }
    }
  })
})

describe('shortcutFor', () => {
  it('derives part shortcuts from the registry, first match wins', () => {
    expect(shortcutFor('part', 'undo')).toBe('ctrl+z')
    expect(shortcutFor('part', 'redo')).toBe('ctrl+shift+z')
    expect(shortcutFor('part', 'delete_selected')).toBe('delete')
    expect(shortcutFor('part', 'finish_draw')).toBe('enter')
    expect(shortcutFor('part', 'add_extrude')).toBe('e')
    expect(shortcutFor('part', 'apply_equal_length')).toBe('e')
    expect(shortcutFor('part', 'view_home')).toBe('f')
    expect(shortcutFor('part', 'toggle_plane_visibility')).toBe('p')
    expect(shortcutFor('part', 'apply_horizontal')).toBe('h')
    expect(shortcutFor('part', 'set_tool_line')).toBe('l')
  })

  it('derives assembly shortcuts and leaves part-only commands unbound', () => {
    expect(shortcutFor('assembly', 'undo')).toBe('ctrl+z')
    expect(shortcutFor('assembly', 'redo')).toBe('ctrl+shift+z')
    expect(shortcutFor('assembly', 'delete_selected')).toBe('delete')
    expect(shortcutFor('assembly', 'view_home')).toBe('f')
    expect(shortcutFor('assembly', 'cancel_edit')).toBe('escape')
    expect(shortcutFor('assembly', 'add_extrude')).toBeUndefined()
    expect(shortcutFor('assembly', 'finish_draw')).toBeUndefined()
    expect(shortcutFor('assembly', 'apply_equal_length')).toBeUndefined()
    expect(shortcutFor('assembly', 'set_tool_line')).toBeUndefined()
  })

  it('derives drawing shortcuts, including c and s for the fit tools', () => {
    expect(shortcutFor('drawing', 'undo')).toBe('ctrl+z')
    expect(shortcutFor('drawing', 'fit_sheet')).toBe('f')
    expect(shortcutFor('drawing', 'start_centre_mark')).toBe('c')
    expect(shortcutFor('drawing', 'start_section_view')).toBe('s')
    expect(shortcutFor('drawing', 'cancel_edit')).toBe('escape')
    expect(shortcutFor('drawing', 'start_projected_view')).toBe('p')
    expect(shortcutFor('drawing', 'start_dimension')).toBe('d')
    expect(shortcutFor('drawing', 'view_home')).toBeUndefined()
    expect(shortcutFor('drawing', 'add_extrude')).toBeUndefined()
  })

  it('leaves unbound part commands undefined', () => {
    for (const command of ['apply_fixed', 'apply_parallel', 'apply_offset', 'toggle_sheet_view'] as const) {
      expect(shortcutFor('part', command), command).toBeUndefined()
    }
  })
})

describe('mode split and conflict rules', () => {
  it('resolves e to add_extrude in feature mode and apply_equal_length in sketch mode', () => {
    expect(resolveKeybinding('e', 'part', false)?.command).toBe('add_extrude')
    expect(resolveKeybinding('e', 'part', true)?.command).toBe('apply_equal_length')
  })

  it('generated bindings do not shadow base or part in the same context', () => {
    const baseKeys = new Set(BASE_KEYBINDINGS.map(b => b.key))
    const partKeys = new Set(PART_KEYBINDINGS.map(b => b.key))
    for (const binding of GENERATED_PART_KEYBINDINGS) {
      expect(baseKeys.has(binding.key), `${binding.key} shadows base`).toBe(false)
      expect(partKeys.has(binding.key), `${binding.key} shadows part`).toBe(false)
    }
  })

  it('validateKeybindings throws on a duplicate (scope, key)', () => {
    const binding = (scope: Keybinding['scope'], key: string): Keybinding => ({
      key, command: 'undo', label: 'Undo', description: 'Undo', scope,
    })
    expect(() => validateKeybindings([binding('base', 'x'), binding('base', 'x')])).toThrow(/twice/)
  })

  it('validateKeybindings throws when a generated binding shadows base or part', () => {
    const binding = (scope: Keybinding['scope'], key: string, generated?: true): Keybinding => ({
      key, command: 'undo', label: 'Undo', description: 'Undo', scope, ...(generated ? { generated: true } : {}),
    })
    expect(() => validateKeybindings([binding('base', 'x'), binding('part', 'x', true)])).toThrow(/shadows/)
    expect(() => validateKeybindings([binding('part', 'y'), binding('part', 'y', true)])).toThrow()
  })

  it('accepts a legal higher-scope override such as the e split', () => {
    const binding = (scope: Keybinding['scope'], key: string, command: Keybinding['command'], generated?: true): Keybinding => ({
      key, command, label: 'x', description: 'x', scope, ...(generated ? { generated: true } : {}),
    })
    expect(() => validateKeybindings([
      binding('part', 'e', 'apply_equal_length', true),
      binding('feature', 'e', 'add_extrude'),
    ])).not.toThrow()
  })
})

describe('keybindingsFor', () => {
  it('without an editor returns all editors in base-to-drawing order, deduped by key and command', () => {
    const rows = keybindingsFor()
    expect(rows.slice(0, BASE_KEYBINDINGS.length)).toEqual(BASE_KEYBINDINGS)
    expect(rows.some(r => r.key === 'enter' && r.command === 'finish_draw' && r.scope === 'sketch')).toBe(true)
    expect(rows.some(r => r.key === 'e' && r.command === 'add_extrude' && r.scope === 'feature')).toBe(true)
    expect(rows.some(r => r.key === 'e' && r.command === 'apply_equal_length' && r.scope === 'part')).toBe(true)
    expect(rows.some(r => r.key === 'p' && r.command === 'start_projected_view' && r.scope === 'drawing')).toBe(true)
    expect(rows.filter(r => r.key === 'escape' && r.command === 'cancel_edit')).toHaveLength(1)
    expect(rows.filter(r => r.key === 'ctrl+z')).toHaveLength(1)
    const ids = rows.map(r => `${r.key}:${r.command}`)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('excludes native bindings from every form', () => {
    const nativeCommands = new Set<string>(NATIVE_KEYBINDINGS.map(b => b.command))
    for (const rows of [keybindingsFor(), keybindingsFor('part'), keybindingsFor('assembly'), keybindingsFor('drawing')]) {
      for (const row of rows) {
        expect(nativeCommands.has(row.command), row.command).toBe(false)
      }
    }
  })

  it('strips base rows overridden by sketch or feature scopes', () => {
    const sketch = SKETCH_KEYBINDINGS as unknown as Keybinding[]
    const feature = FEATURE_KEYBINDINGS as unknown as Keybinding[]
    try {
      sketch.push({ key: 'delete', command: 'cancel_draw', label: 'x', description: 'x', scope: 'sketch' })
      feature.push({ key: 'ctrl+z', command: 'redo', label: 'x', description: 'x', scope: 'feature' })
      const rows = keybindingsFor('part')
      expect(rows.filter(r => r.key === 'delete').map(r => r.scope)).toEqual(['sketch'])
      expect(rows.filter(r => r.key === 'ctrl+z').map(r => r.scope)).toEqual(['feature'])
      expect(rows.some(r => r.scope === 'base' && (r.key === 'delete' || r.key === 'ctrl+z'))).toBe(false)
    } finally {
      sketch.pop()
      feature.pop()
    }
  })

  it('retains scope and keeps only the requested editor effective bindings', () => {
    const part = keybindingsFor('part')
    expect(part.some(r => r.scope === 'base' && r.command === 'undo')).toBe(true)
    expect(part.some(r => r.scope === 'part' && r.command === 'toggle_plane_visibility')).toBe(true)
    expect(part.some(r => r.scope === 'sketch' && r.command === 'finish_draw')).toBe(true)
    expect(part.some(r => r.scope === 'feature' && r.command === 'add_extrude')).toBe(true)
    expect(part.some(r => r.scope === 'assembly' || r.scope === 'drawing')).toBe(false)
    expect(part.filter(r => r.key === 'e').map(r => r.command)).toEqual(['apply_equal_length', 'add_extrude'])
    expect(part.filter(r => r.key === 'escape')).toHaveLength(1)

    const assembly = keybindingsFor('assembly')
    expect(assembly.some(r => r.scope === 'assembly' && r.command === 'cancel_edit')).toBe(true)
    expect(assembly.some(r => r.scope === 'assembly' && r.command === 'view_home')).toBe(true)
    expect(assembly.some(r => r.scope === 'part' || r.scope === 'sketch' || r.scope === 'feature' || r.scope === 'drawing')).toBe(false)
    expect(assembly.filter(r => r.key === 'escape')).toHaveLength(1)

    const drawing = keybindingsFor('drawing')
    expect(drawing.some(r => r.scope === 'drawing' && r.command === 'start_projected_view')).toBe(true)
    expect(drawing.some(r => r.scope === 'part' || r.scope === 'assembly')).toBe(false)
    expect(drawing.filter(r => r.key === 'escape')).toHaveLength(1)
  })
})
