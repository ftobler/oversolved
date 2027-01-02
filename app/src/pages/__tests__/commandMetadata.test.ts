import { describe, it, expect } from 'vitest'
import { CONSTRAINTS, ENTITIES } from '@/registry'
import { MATE_KINDS } from '@/utils/mateKinds'
import { PART_COMMAND_SPECS } from '@/pages/commandEntries'
import { ASSEMBLY_COMMAND_SPECS } from '@/session/assemblyCommandSpecs'
import { DRAWING_COMMAND_SPECS } from '@/session/drawingCommandSpecs'
import type { ErasedCommandSpec } from '@/utils/core/commandSpec'

const ALL_TABLES = [
  ['part', PART_COMMAND_SPECS],
  ['assembly', ASSEMBLY_COMMAND_SPECS],
  ['drawing', DRAWING_COMMAND_SPECS],
] as const

function byId<Ctx extends { editor: 'part' | 'assembly' | 'drawing' }>(
  specs: readonly ErasedCommandSpec<Ctx>[],
) {
  return Object.fromEntries(specs.map(s => [s.id, s]))
}

function expectExactCategories(
  specs: readonly ErasedCommandSpec<never>[],
  groups: Record<string, readonly string[]>,
): void {
  const expected = new Map<string, string>()
  for (const [category, ids] of Object.entries(groups)) {
    for (const id of ids) {
      expect(expected.has(id), `"${id}" listed in two category groups`).toBe(false)
      expected.set(id, category)
    }
  }
  expect([...expected.keys()].sort()).toEqual(specs.map(s => s.id).sort())
  for (const spec of specs) {
    expect(spec.category, `category of "${spec.id}"`).toBe(expected.get(spec.id))
  }
}

describe('command spec metadata', () => {
  it('pins the part table categories', () => {
    const ids = PART_COMMAND_SPECS.map(s => s.id)
    const constraintIds = CONSTRAINTS.map(c => `apply_${c.kind}`)
    expectExactCategories(PART_COMMAND_SPECS, {
      edit: [
        'undo', 'redo', 'delete_selected', 'cancel_draw', 'finish_draw',
        'mirror_entities', 'fillet_corners', 'pattern_entities', 'apply_offset',
        'toggle_construction',
      ],
      view: [
        'view_home', 'toggle_sketch_plane_visibility', 'toggle_plane_visibility',
        'toggle_sheet_view',
      ],
      tools: ids.filter(id => id.startsWith('set_tool_')),
      constraints: [...constraintIds, 'freeze_projection'],
      features: ids.filter(id => id.startsWith('add_') || id === 'derive_part'),
    })
  })

  it('pins the assembly table categories', () => {
    const ids = ASSEMBLY_COMMAND_SPECS.map(s => s.id)
    const mateInserts = MATE_KINDS.map(kind => `insert_mate_${kind}`)
    const features = new Set(['export_assembly', 'insert_part_instance', ...mateInserts])
    const edit = new Set(['undo', 'redo', 'delete_selected', 'cancel_edit'])
    expectExactCategories(ASSEMBLY_COMMAND_SPECS, {
      edit: [...edit],
      view: ['view_home'],
      features: [...features],
      assembly: ids.filter(id => !features.has(id) && !edit.has(id) && id !== 'view_home'),
    })
  })

  it('pins the drawing table categories', () => {
    expectExactCategories(DRAWING_COMMAND_SPECS, {
      edit: ['undo', 'redo', 'delete_selected', 'cancel_edit'],
      view: ['fit_sheet'],
      drawing: [
        'add_sheet', 'add_base_view', 'add_projected_view', 'add_note', 'add_text',
        'start_projected_view', 'start_section_view', 'start_detail_view',
        'start_local_cut', 'start_note', 'start_text', 'start_dimension',
        'start_centre_mark', 'export_svg',
      ],
    })
  })

  it('pins dialog adapter keys on exactly the three numeric specs', () => {
    const part = byId(PART_COMMAND_SPECS)
    expect(part.fillet_corners.dialog).toBe('fillet')
    expect(part.pattern_entities.dialog).toBe('pattern')
    expect(part.apply_offset.dialog).toBe('offset')
    const expectedCount = 3
    let count = 0
    for (const [, specs] of ALL_TABLES) {
      for (const spec of specs) {
        if (spec.dialog !== undefined) count += 1
        if (!(spec.id in part) || spec.id !== 'fillet_corners' && spec.id !== 'pattern_entities' && spec.id !== 'apply_offset') {
          expect(spec.dialog, `dialog on "${spec.id}"`).toBeUndefined()
        }
      }
    }
    expect(count).toBe(expectedCount)
  })

  it('marks acceptsNoPayload only on no-params specs of every table', () => {
    for (const [editor, specs] of ALL_TABLES) {
      for (const spec of specs) {
        if (spec.params.fields.length === 0) {
          expect(spec.params.acceptsNoPayload, `${editor} ${spec.id}`).toBe(true)
        } else {
          expect('acceptsNoPayload' in spec.params, `${editor} ${spec.id}`).toBe(false)
        }
      }
    }
  })

  it('describes only the constraint specs and ENTITIES-derived tool specs', () => {
    const part = byId(PART_COMMAND_SPECS)
    for (const c of CONSTRAINTS) {
      expect(part[`apply_${c.kind}`].description, `apply_${c.kind}`).toBe(c.description)
    }
    for (const e of ENTITIES) {
      if (!e.activeTool || e.activeTool === 'project') continue
      expect(part[`set_tool_${e.activeTool}`].description, `set_tool_${e.activeTool}`).toBe(e.description)
    }
    const described = new Set<string>([
      ...CONSTRAINTS.map(c => `apply_${c.kind}`),
      ...ENTITIES.filter(e => e.activeTool && e.activeTool !== 'project').map(e => `set_tool_${e.activeTool}`),
    ])
    for (const [editor, specs] of ALL_TABLES) {
      for (const spec of specs) {
        if (described.has(spec.id)) continue
        expect(spec.description, `${editor} ${spec.id}`).toBeUndefined()
      }
    }
  })

  it('preserves metadata through sketchOnly and partFeatureOnly wrappers', () => {
    const part = byId(PART_COMMAND_SPECS)
    // sketchOnly over a constraint: category, description and no-payload survive.
    expect(part.apply_horizontal.category).toBe('constraints')
    expect(part.apply_horizontal.description).toBe(
      CONSTRAINTS.find(c => c.kind === 'horizontal')!.description,
    )
    expect(part.apply_horizontal.params.acceptsNoPayload).toBe(true)
    // sketchOnly over a hand-written literal: category, dialog and params survive.
    expect(part.apply_offset.category).toBe('edit')
    expect(part.apply_offset.dialog).toBe('offset')
    expect('acceptsNoPayload' in part.apply_offset.params).toBe(false)
    // partFeatureOnly over a feature add: category, shortcut and no-payload survive.
    expect(part.add_extrude.category).toBe('features')
    expect(part.add_extrude.shortcut).toBe('e')
    expect(part.add_extrude.params.acceptsNoPayload).toBe(true)
    expect(part.add_sheet_metal_start.category).toBe('features')
    expect(part.add_sheet_metal_start.params.acceptsNoPayload).toBe(true)
  })
})
