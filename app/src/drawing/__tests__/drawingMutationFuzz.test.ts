// @vitest-environment node
//
// The seeded drawing mutation fuzz: a valid drawing with every feature kind
// the drawing editor can author is mutated, undone and redone through the real
// DrawingSession, then saved to YAML and reopened through the document engine.
// It needs no OCC, only doc-wasm, so the PR gate pins a few seeds and the
// fuzz-session recipe widens the same sweep without touching the geometry
// fuzz's kernel budget.

import { beforeAll, describe, expect, it } from 'vitest'
import { isDeepStrictEqual } from 'node:util'
import { installDrawingWasm } from '../engine'
import { newDrawingSession, openDrawingSession, type DrawingSession } from '../session'
import { drawingYamlToJson, saveDrawingYaml } from '../persist'
import { loadDocWasmNode } from '@/wasm-kernel/loadDocWasmNode'
import { makePrng } from '@/utils/core/prng'
import { envInt } from '@/testing/__tests__/envInt'
import type {
  Anchor,
  AnchorRole,
  DimKind,
  DrawingDoc,
  DrawingFeature,
  DrawingMutation,
  NamedView,
  ProjectedSide,
  Ratio,
  SheetSize,
  Side,
  TangentEdges,
  TitleBlockField,
} from '@/types/generated/drawing'

const wasm = loadDocWasmNode()
const describeWasm = wasm ? describe : describe.skip

const SEEDS = envInt('DRAWING_FUZZ_SEEDS', 8)
const STEPS = envInt('DRAWING_FUZZ_STEPS', 40)

const NAMED_VIEWS: readonly NamedView[] = ['front', 'back', 'top', 'bottom', 'left', 'right', 'iso']
const SIDES: readonly Side[] = ['left', 'right', 'above', 'below']
const PROJECTED_SIDES: readonly ProjectedSide[] = [
  'left', 'right', 'above', 'below', 'above_left', 'above_right', 'below_left', 'below_right',
]
const TITLE_FIELDS: readonly TitleBlockField[] = [
  'title', 'subtitle', 'number', 'revision', 'material', 'tolerances',
  'surface_finish', 'drawn_by', 'checked_by', 'approved_by',
]
const TANGENT_EDGES: readonly TangentEdges[] = ['hidden', 'thin', 'visible']
const DIM_KINDS: readonly DimKind[] = ['linear', 'aligned', 'radius', 'diameter', 'angle']
const LINE_ROLES: readonly AnchorRole[] = ['start', 'end', 'mid']
const ALL_KINDS: readonly DrawingFeature['kind'][] = [
  'sheet', 'base_view', 'projected_view', 'section_view', 'detail_view',
  'local_cut', 'note', 'text', 'dimension', 'centre_mark',
]
const KNOWN_KINDS = new Set<DrawingFeature['kind']>(ALL_KINDS)

type FeatureOf<K extends DrawingFeature['kind']> = Extract<DrawingFeature, { kind: K }>

function featuresOf<K extends DrawingFeature['kind']>(doc: DrawingDoc, kind: K): FeatureOf<K>[] {
  return doc.features.filter((feature): feature is FeatureOf<K> => feature.kind === kind)
}

function featureRef(feature: { id: string }): string {
  return `@${feature.id}`
}

function pick<T>(rnd: () => number, items: readonly T[]): T {
  return items[Math.floor(rnd() * items.length) % items.length]!
}

function coord(rnd: () => number, min: number, max: number): number {
  return Math.round((min + rnd() * (max - min)) * 10) / 10
}

function point(rnd: () => number): [number, number] {
  return [coord(rnd, 40, 380), coord(rnd, 40, 260)]
}

function ratio(rnd: () => number): Ratio {
  const choices: readonly Ratio[] = [[1, 1], [2, 1], [1, 2], [5, 2]]
  const chosen = pick(rnd, choices)
  return [chosen[0], chosen[1]]
}

function sheetSize(rnd: () => number): SheetSize {
  const sizes = ['A0', 'A1', 'A2', 'A3', 'A4', 'AnsiA', 'AnsiB', 'AnsiC', 'AnsiD', 'AnsiE'] as const
  if (rnd() < 0.12) return { custom: { width: 300, height: 200 } }
  return pick(rnd, sizes)
}

function anchor(rnd: () => number, role: AnchorRole = pick(rnd, LINE_ROLES)): Anchor {
  return { ref: `q${Math.floor(rnd() * 1000) + 1}`, role }
}

interface FuzzContext {
  doc: DrawingDoc
  rnd: () => number
  nextId: (prefix: string) => string
}

function someFeature(
  ctx: FuzzContext,
  kinds: readonly DrawingFeature['kind'][],
): DrawingFeature | undefined {
  const wanted = new Set(kinds)
  const items = ctx.doc.features.filter(feature => wanted.has(feature.kind))
  return items.length === 0 ? undefined : pick(ctx.rnd, items)
}

function someRef(ctx: FuzzContext, kinds: readonly DrawingFeature['kind'][]): string | null {
  const feature = someFeature(ctx, kinds)
  return feature === undefined ? null : featureRef(feature)
}

function drawingField(ctx: FuzzContext): DrawingMutation {
  if (ctx.rnd() < 0.5) {
    return {
      type: 'set_drawing_field',
      field: 'projection',
      value: ctx.doc.projection === 'third_angle' ? 'first_angle' : 'third_angle',
    }
  }
  return {
    type: 'set_drawing_field',
    field: 'length_unit',
    value: ctx.doc.length_unit === 'inch' ? 'mm' : 'inch',
  }
}

function addSheet(ctx: FuzzContext): DrawingMutation {
  return {
    type: 'add_sheet',
    id: ctx.nextId('s'),
    size: sheetSize(ctx.rnd),
    orientation: ctx.rnd() < 0.5 ? 'landscape' : 'portrait',
    scale: ratio(ctx.rnd),
  }
}

function setSheetField(ctx: FuzzContext): DrawingMutation | null {
  const sheet = featuresOf(ctx.doc, 'sheet').length > 0
    ? pick(ctx.rnd, featuresOf(ctx.doc, 'sheet'))
    : undefined
  if (sheet === undefined) return null
  const target = featureRef(sheet)
  switch (pick(ctx.rnd, ['size', 'orientation', 'scale'] as const)) {
    case 'size':
      return { type: 'set_sheet_field', target, field: 'size', value: sheetSize(ctx.rnd) }
    case 'orientation':
      return {
        type: 'set_sheet_field',
        target,
        field: 'orientation',
        value: sheet.sheet.orientation === 'landscape' ? 'portrait' : 'landscape',
      }
    case 'scale':
      return { type: 'set_sheet_field', target, field: 'scale', value: ratio(ctx.rnd) }
  }
}

function setTitleBlockField(ctx: FuzzContext): DrawingMutation | null {
  const sheets = featuresOf(ctx.doc, 'sheet')
  if (sheets.length === 0) return null
  const target = featureRef(pick(ctx.rnd, sheets))
  const field = pick(ctx.rnd, TITLE_FIELDS)
  return {
    type: 'set_title_block_field',
    target,
    field,
    value: ctx.rnd() < 0.25 ? null : `${field}-${Math.floor(ctx.rnd() * 1000)}`,
  }
}

function addBaseView(ctx: FuzzContext): DrawingMutation | null {
  const sheets = featuresOf(ctx.doc, 'sheet')
  if (sheets.length === 0) return null
  return {
    type: 'add_base_view',
    id: ctx.nextId('v'),
    sheet: featureRef(pick(ctx.rnd, sheets)),
    source: { doc_id: 'part-demo', kind: 'part' },
    orientation: { named: pick(ctx.rnd, NAMED_VIEWS) },
    at: point(ctx.rnd),
    ...(ctx.rnd() < 0.3 ? { scale: ratio(ctx.rnd) } : {}),
  }
}

function addProjectedView(ctx: FuzzContext): DrawingMutation | null {
  const bases = featuresOf(ctx.doc, 'base_view')
  if (bases.length === 0) return null
  const parent = featureRef(pick(ctx.rnd, bases))
  const from = pick(ctx.rnd, PROJECTED_SIDES)
  const diagonal = from.includes('_')
  return {
    type: 'add_projected_view',
    id: ctx.nextId('v'),
    parent,
    from,
    ...(diagonal ? { shift: point(ctx.rnd) } : { offset: coord(ctx.rnd, 40, 140) }),
  }
}

function addSectionView(ctx: FuzzContext): DrawingMutation | null {
  const parent = someRef(ctx, ['base_view'])
  if (parent === null) return null
  return {
    type: 'add_section_view',
    id: ctx.nextId('v'),
    parent,
    line: {
      type: 'at',
      orientation: ctx.rnd() < 0.5 ? 'vertical' : 'horizontal',
      position: coord(ctx.rnd, -20, 20),
    },
    from: pick(ctx.rnd, SIDES),
    offset: coord(ctx.rnd, 60, 150),
  }
}

function setSectionField(ctx: FuzzContext): DrawingMutation | null {
  const sections = featuresOf(ctx.doc, 'section_view')
  if (sections.length === 0) return null
  const target = featureRef(pick(ctx.rnd, sections))
  switch (pick(ctx.rnd, ['line', 'from', 'letter', 'hidden_lines', 'uncut', 'ends', 'at', 'line_labels'] as const)) {
    case 'line':
      return {
        type: 'set_section_field',
        target,
        field: 'line',
        value: {
          type: 'at',
          orientation: ctx.rnd() < 0.5 ? 'vertical' : 'horizontal',
          position: coord(ctx.rnd, -20, 20),
        },
      }
    case 'from':
      return { type: 'set_section_field', target, field: 'from', value: { from: pick(ctx.rnd, SIDES) } }
    case 'letter':
      return { type: 'set_section_field', target, field: 'letter', value: { letter: pick(ctx.rnd, ['B', 'C', 'D', 'E'] as const) } }
    case 'hidden_lines':
      return { type: 'set_section_field', target, field: 'hidden_lines', value: ctx.rnd() < 0.5 }
    case 'uncut':
      return { type: 'set_section_field', target, field: 'uncut', value: { uncut: ctx.rnd() < 0.5 ? [] : ['body_demo'] } }
    case 'ends':
      return {
        type: 'set_section_field',
        target,
        field: 'ends',
        value: ctx.rnd() < 0.25 ? null : { ends: { start: 0, end: coord(ctx.rnd, 5, 30) } },
      }
    case 'at':
      return { type: 'set_section_field', target, field: 'at', value: ctx.rnd() < 0.25 ? null : { at: point(ctx.rnd) } }
    case 'line_labels':
      return {
        type: 'set_section_field',
        target,
        field: 'line_labels',
        value: ctx.rnd() < 0.25
          ? null
          : { line_labels: { start: { out: coord(ctx.rnd, 5, 20), ahead: coord(ctx.rnd, 2, 12) } } },
      }
  }
}

function addDetailView(ctx: FuzzContext): DrawingMutation | null {
  const sheets = featuresOf(ctx.doc, 'sheet')
  const parent = someRef(ctx, ['base_view', 'projected_view', 'section_view'])
  if (sheets.length === 0 || parent === null) return null
  return {
    type: 'add_detail_view',
    id: ctx.nextId('v'),
    parent,
    center: [coord(ctx.rnd, -20, 20), coord(ctx.rnd, -20, 20)],
    radius: coord(ctx.rnd, 5, 30),
    scale: ratio(ctx.rnd),
    sheet: featureRef(pick(ctx.rnd, sheets)),
    at: point(ctx.rnd),
  }
}

function setDetailField(ctx: FuzzContext): DrawingMutation | null {
  const details = featuresOf(ctx.doc, 'detail_view')
  if (details.length === 0) return null
  const target = featureRef(pick(ctx.rnd, details))
  switch (pick(ctx.rnd, ['scale', 'radius', 'at', 'center', 'letter', 'circle_label', 'sheet', 'parent'] as const)) {
    case 'scale':
      return { type: 'set_detail_field', target, field: 'scale', value: { scale: ratio(ctx.rnd) } }
    case 'radius':
      return { type: 'set_detail_field', target, field: 'radius', value: { radius: coord(ctx.rnd, 5, 30) } }
    case 'at':
      return { type: 'set_detail_field', target, field: 'at', value: { at: point(ctx.rnd) } }
    case 'center':
      return {
        type: 'set_detail_field',
        target,
        field: 'center',
        value: { center: [coord(ctx.rnd, -20, 20), coord(ctx.rnd, -20, 20)] },
      }
    case 'letter':
      return { type: 'set_detail_field', target, field: 'letter', value: { letter: pick(ctx.rnd, ['B', 'C', 'D', 'E'] as const) } }
    case 'circle_label':
      return {
        type: 'set_detail_field',
        target,
        field: 'circle_label',
        value: ctx.rnd() < 0.25
          ? null
          : { circle_label: { angle: coord(ctx.rnd, -180, 180), gap: coord(ctx.rnd, -5, 20) } },
      }
    case 'sheet': {
      const sheets = featuresOf(ctx.doc, 'sheet')
      if (sheets.length === 0) return null
      return { type: 'set_detail_field', target, field: 'sheet', value: { sheet: featureRef(pick(ctx.rnd, sheets)) } }
    }
    case 'parent': {
      const parent = someRef(ctx, ['base_view', 'projected_view', 'section_view'])
      if (parent === null) return null
      return { type: 'set_detail_field', target, field: 'parent', value: { parent } }
    }
  }
}

function addLocalCut(ctx: FuzzContext): DrawingMutation | null {
  const view = someRef(ctx, ['base_view', 'projected_view'])
  if (view === null) return null
  const x = coord(ctx.rnd, -20, 5)
  const y = coord(ctx.rnd, -15, 5)
  return {
    type: 'add_local_cut',
    id: ctx.nextId('c'),
    view,
    boundary: [[x, y], [x + 22, y], [x + 24, y + 18], [x, y + 20]],
    depth: coord(ctx.rnd, 1, 6),
  }
}

function setLocalCutField(ctx: FuzzContext): DrawingMutation | null {
  const cuts = featuresOf(ctx.doc, 'local_cut')
  if (cuts.length === 0) return null
  const target = featureRef(pick(ctx.rnd, cuts))
  switch (pick(ctx.rnd, ['boundary', 'depth', 'uncut'] as const)) {
    case 'boundary': {
      const x = coord(ctx.rnd, -20, 5)
      const y = coord(ctx.rnd, -15, 5)
      return {
        type: 'set_local_cut_field',
        target,
        field: 'boundary',
        value: [[x, y], [x + 20, y], [x + 22, y + 16], [x, y + 18]],
      }
    }
    case 'depth':
      return { type: 'set_local_cut_field', target, field: 'depth', value: coord(ctx.rnd, 1, 6) }
    case 'uncut':
      return { type: 'set_local_cut_field', target, field: 'uncut', value: { uncut: [] } }
  }
}

function moveView(ctx: FuzzContext): DrawingMutation | null {
  const target = someRef(ctx, ['base_view', 'projected_view', 'section_view', 'detail_view'])
  return target === null ? null : { type: 'move_view', target, to: point(ctx.rnd) }
}

function moveViewLabel(ctx: FuzzContext): DrawingMutation | null {
  const target = someRef(ctx, ['base_view', 'section_view', 'detail_view'])
  return target === null ? null : { type: 'move_view_label', target, to: point(ctx.rnd) }
}

function setViewField(ctx: FuzzContext): DrawingMutation | null {
  const views = ctx.doc.features.filter(feature => feature.kind === 'base_view' || feature.kind === 'projected_view')
  if (views.length === 0) return null
  const target = featureRef(pick(ctx.rnd, views))
  switch (pick(ctx.rnd, ['scale', 'orientation', 'hidden_lines', 'tangent_edges', 'algo', 'bodies', 'instances', 'source'] as const)) {
    case 'scale':
      return { type: 'set_view_field', target, field: 'scale', value: ctx.rnd() < 0.25 ? null : ratio(ctx.rnd) }
    case 'orientation':
      return {
        type: 'set_view_field',
        target,
        field: 'orientation',
        value: { named: pick(ctx.rnd, NAMED_VIEWS) },
      }
    case 'hidden_lines':
      return { type: 'set_view_field', target, field: 'hidden_lines', value: ctx.rnd() < 0.5 }
    case 'tangent_edges':
      return { type: 'set_view_field', target, field: 'tangent_edges', value: pick(ctx.rnd, TANGENT_EDGES) }
    case 'algo':
      return { type: 'set_view_field', target, field: 'algo', value: ctx.rnd() < 0.5 ? 'exact' : 'poly' }
    case 'bodies':
      return { type: 'set_view_field', target, field: 'bodies', value: ctx.rnd() < 0.3 ? null : ['body_demo'] }
    case 'instances':
      return { type: 'set_view_field', target, field: 'instances', value: [] }
    case 'source':
      return {
        type: 'set_view_field',
        target,
        field: 'source',
        value: { doc_id: `part-${Math.floor(ctx.rnd() * 3) + 1}`, kind: 'part' },
      }
  }
}

function attachOf(ctx: FuzzContext): { attach: { sheet: string } | { view: string }; view: boolean } | null {
  const sheets = featuresOf(ctx.doc, 'sheet')
  const view = someRef(ctx, ['base_view', 'projected_view', 'section_view', 'detail_view'])
  if (ctx.rnd() < 0.35 && sheets.length > 0) {
    return { attach: { sheet: featureRef(pick(ctx.rnd, sheets)) }, view: false }
  }
  if (sheets.length === 0 && view === null) return null
  if (view !== null && (ctx.rnd() < 0.65 || sheets.length === 0)) {
    return { attach: { view }, view: true }
  }
  return { attach: { sheet: featureRef(pick(ctx.rnd, sheets)) }, view: false }
}

function addNote(ctx: FuzzContext): DrawingMutation | null {
  const target = attachOf(ctx)
  if (target === null) return null
  const anchored = target.view && ctx.rnd() < 0.5
  const leader = anchored
    ? { anchor: anchor(ctx.rnd), at: point(ctx.rnd) }
    : { at: [coord(ctx.rnd, -40, 40), coord(ctx.rnd, -40, 40)] as [number, number] }
  return {
    type: 'add_note',
    id: ctx.nextId('n'),
    attach: target.attach,
    at: [coord(ctx.rnd, -40, 40), coord(ctx.rnd, -40, 40)],
    text: `Fuzz note ${Math.floor(ctx.rnd() * 1000)}`,
    leader,
    ...(ctx.rnd() < 0.3 ? { leader_style: pick(ctx.rnd, ['none', 'arrow', 'dot'] as const) } : {}),
  }
}

function setNoteField(ctx: FuzzContext): DrawingMutation | null {
  const notes = featuresOf(ctx.doc, 'note')
  if (notes.length === 0) return null
  const note = pick(ctx.rnd, notes)
  const target = featureRef(note)
  switch (pick(ctx.rnd, ['text', 'at', 'leader', 'leader_style', 'attach'] as const)) {
    case 'text':
      return { type: 'set_note_field', target, field: 'text', value: `Note ${Math.floor(ctx.rnd() * 1000)}` }
    case 'at':
      return { type: 'set_note_field', target, field: 'at', value: [coord(ctx.rnd, -40, 40), coord(ctx.rnd, -40, 40)] }
    case 'leader': {
      const anchored = 'view' in note.note.attach && ctx.rnd() < 0.5
      return {
        type: 'set_note_field',
        target,
        field: 'leader',
        value: anchored
          ? { anchor: anchor(ctx.rnd), at: point(ctx.rnd) }
          : { at: [coord(ctx.rnd, -40, 40), coord(ctx.rnd, -40, 40)] },
      }
    }
    case 'leader_style':
      return {
        type: 'set_note_field',
        target,
        field: 'leader_style',
        value: ctx.rnd() < 0.25 ? null : pick(ctx.rnd, ['none', 'arrow', 'dot'] as const),
      }
    case 'attach': {
      const next = attachOf(ctx)
      if (next === null) return null
      return {
        type: 'set_note_field',
        target,
        field: 'attach',
        value: {
          attach: next.attach,
          at: [coord(ctx.rnd, -40, 40), coord(ctx.rnd, -40, 40)],
          leader: next.view && ctx.rnd() < 0.5
            ? { anchor: anchor(ctx.rnd), at: point(ctx.rnd) }
            : { at: [coord(ctx.rnd, -40, 40), coord(ctx.rnd, -40, 40)] },
        },
      }
    }
  }
}

function addText(ctx: FuzzContext): DrawingMutation | null {
  const target = attachOf(ctx)
  if (target === null) return null
  return {
    type: 'add_text',
    id: ctx.nextId('t'),
    attach: target.attach,
    at: [coord(ctx.rnd, -40, 40), coord(ctx.rnd, -40, 40)],
    text: `Fuzz text ${Math.floor(ctx.rnd() * 1000)}`,
  }
}

function setTextField(ctx: FuzzContext): DrawingMutation | null {
  const texts = featuresOf(ctx.doc, 'text')
  if (texts.length === 0) return null
  const target = featureRef(pick(ctx.rnd, texts))
  if (ctx.rnd() < 0.5) {
    return {
      type: 'set_text_field',
      target,
      field: 'text',
      value: `Text ${Math.floor(ctx.rnd() * 1000)}`,
    }
  }
  return {
    type: 'set_text_field',
    target,
    field: 'at',
    value: [coord(ctx.rnd, -40, 40), coord(ctx.rnd, -40, 40)],
  }
}

function renameFeature(ctx: FuzzContext): DrawingMutation | null {
  const feature = someFeature(ctx, ALL_KINDS)
  if (feature === undefined) return null
  return { type: 'rename_feature', target: featureRef(feature), label: `Fuzz ${Math.floor(ctx.rnd() * 1000) || 1}` }
}

function setFeatureVisible(ctx: FuzzContext): DrawingMutation | null {
  const feature = someFeature(ctx, ALL_KINDS.filter(kind => kind !== 'sheet'))
  if (feature === undefined) return null
  const visible = 'visible' in feature ? feature.visible === false : true
  return { type: 'set_feature_visible', target: featureRef(feature), visible }
}

function moveFeature(ctx: FuzzContext): DrawingMutation | null {
  const feature = someFeature(ctx, ALL_KINDS)
  if (feature === undefined) return null
  const sameKind = ctx.doc.features.filter(row => row.kind === feature.kind)
  const index = Math.floor(ctx.rnd() * sameKind.length) % sameKind.length
  return { type: 'move_feature', target: featureRef(feature), index }
}

function addDimension(ctx: FuzzContext): DrawingMutation | null {
  const view = someRef(ctx, ['base_view', 'projected_view', 'section_view'])
  if (view === null) return null
  const kind = pick(ctx.rnd, DIM_KINDS)
  const textAt: [number, number] = [coord(ctx.rnd, -40, 40), coord(ctx.rnd, -40, 40)]
  const id = ctx.nextId('d')
  switch (kind) {
    case 'linear':
      return {
        type: 'add_dimension',
        id,
        view,
        kind,
        along: pick(ctx.rnd, ['x', 'y', 'z', 'view_x', 'view_y'] as const),
        a: anchor(ctx.rnd),
        b: anchor(ctx.rnd),
        text_at: textAt,
      }
    case 'aligned':
      return { type: 'add_dimension', id, view, kind, a: anchor(ctx.rnd), b: anchor(ctx.rnd), text_at: textAt }
    case 'diameter':
    case 'radius':
      return { type: 'add_dimension', id, view, kind, a: anchor(ctx.rnd, 'whole'), text_at: textAt }
    case 'angle':
      return { type: 'add_dimension', id, view, kind, a: anchor(ctx.rnd), b: anchor(ctx.rnd), text_at: textAt }
  }
}

function addCentreMark(ctx: FuzzContext): DrawingMutation | null {
  const view = someRef(ctx, ['base_view', 'projected_view', 'section_view', 'detail_view'])
  if (view === null) return null
  return {
    type: 'add_centre_mark',
    id: ctx.nextId('m'),
    view,
    anchor: anchor(ctx.rnd, ctx.rnd() < 0.5 ? 'center' : 'axis'),
  }
}

function moveDimensionText(ctx: FuzzContext): DrawingMutation | null {
  const dimensions = featuresOf(ctx.doc, 'dimension')
  if (dimensions.length === 0) return null
  return {
    type: 'move_dimension_text',
    target: featureRef(pick(ctx.rnd, dimensions)),
    to: [coord(ctx.rnd, -40, 40), coord(ctx.rnd, -40, 40)],
  }
}

function setDimensionField(ctx: FuzzContext): DrawingMutation | null {
  const dimensions = featuresOf(ctx.doc, 'dimension')
  if (dimensions.length === 0) return null
  const target = featureRef(pick(ctx.rnd, dimensions))
  switch (pick(ctx.rnd, ['text', 'precision', 'tolerance', 'space', 'along', 'kind', 'rays'] as const)) {
    case 'text':
      return {
        type: 'set_dimension_field',
        target,
        field: 'text',
        value: `<>${Math.floor(ctx.rnd() * 100)}`,
      }
    case 'precision':
      return { type: 'set_dimension_field', target, field: 'precision', value: ctx.rnd() < 0.2 ? null : Math.floor(ctx.rnd() * 5) }
    case 'tolerance':
      return {
        type: 'set_dimension_field',
        target,
        field: 'tolerance',
        value: ctx.rnd() < 0.25
          ? null
          : { symmetric: { value: coord(ctx.rnd, 0, 1) } },
      }
    case 'space':
      return {
        type: 'set_dimension_field',
        target,
        field: 'space',
        value: ctx.rnd() < 0.25 ? null : (ctx.rnd() < 0.5 ? '2d' : '3d'),
      }
    case 'along':
      return {
        type: 'set_dimension_field',
        target,
        field: 'along',
        value: ctx.rnd() < 0.25 ? null : pick(ctx.rnd, ['x', 'y', 'z', 'view_x', 'view_y'] as const),
      }
    case 'kind':
      return {
        type: 'set_dimension_field',
        target,
        field: 'kind',
        value: pick(ctx.rnd, ['linear', 'aligned'] as const),
      }
    case 'rays':
      return { type: 'set_dimension_field', target, field: 'rays', value: null }
  }
}

function reattachAnchor(ctx: FuzzContext): DrawingMutation | null {
  const dimensions = featuresOf(ctx.doc, 'dimension')
  if (dimensions.length === 0) return null
  return {
    type: 'reattach_anchor',
    target: featureRef(pick(ctx.rnd, dimensions)),
    which: ctx.rnd() < 0.5 ? 'a' : 'b',
    anchor: anchor(ctx.rnd),
  }
}

function duplicateFeature(ctx: FuzzContext): DrawingMutation | null {
  const target = someRef(ctx, ['base_view', 'note', 'text'])
  if (target === null) return null
  const prefix = target.includes('v') ? 'v' : 'n'
  return {
    type: 'duplicate_feature',
    target,
    id: ctx.nextId(prefix),
    offset: [coord(ctx.rnd, -40, 40), coord(ctx.rnd, -40, 40)],
  }
}

function deleteFeature(ctx: FuzzContext): DrawingMutation | null {
  const feature = someFeature(ctx, ALL_KINDS.filter(kind => kind !== 'sheet'))
    ?? someFeature(ctx, ALL_KINDS)
  if (feature === undefined) return null
  return {
    type: 'delete_feature',
    target: featureRef(feature),
    cascade: ctx.rnd() < 0.6,
  }
}

const BUILDERS: ReadonlyArray<(ctx: FuzzContext) => DrawingMutation | null> = [
  drawingField,
  addSheet,
  setSheetField,
  setTitleBlockField,
  addBaseView,
  addProjectedView,
  addSectionView,
  setSectionField,
  addDetailView,
  setDetailField,
  addLocalCut,
  setLocalCutField,
  moveView,
  moveViewLabel,
  setViewField,
  addNote,
  setNoteField,
  addText,
  setTextField,
  renameFeature,
  setFeatureVisible,
  moveFeature,
  addDimension,
  addCentreMark,
  moveDimensionText,
  setDimensionField,
  reattachAnchor,
  duplicateFeature,
  deleteFeature,
]

function randomMutation(ctx: FuzzContext): DrawingMutation {
  const builder = pick(ctx.rnd, BUILDERS)
  return builder(ctx) ?? drawingField(ctx)
}

function documentProblems(doc: DrawingDoc): string[] {
  const problems: string[] = []
  if (doc.oversolved !== 1) problems.push(`oversolved is ${String(doc.oversolved)}`)
  if (doc.kind !== 'drawing') problems.push(`kind is ${String(doc.kind)}`)
  if (!Array.isArray(doc.features)) return [...problems, 'features is not an array']
  const ids = new Set<string>()
  const refs = new Map<string, DrawingFeature>()
  for (const feature of doc.features as DrawingFeature[]) {
    if (typeof feature.id !== 'string' || feature.id === '') {
      problems.push(`${String(feature.kind)} without an id`)
      continue
    }
    if (ids.has(feature.id)) problems.push(`duplicate id ${feature.id}`)
    ids.add(feature.id)
    if (!KNOWN_KINDS.has(feature.kind)) problems.push(`unknown kind ${String(feature.kind)}`)
    refs.set(`@${feature.id}`, feature)
  }
  const check = (value: unknown, what: string): void => {
    if (typeof value !== 'string' || !value.startsWith('@') || !refs.has(value)) {
      problems.push(`${what} references missing ${String(value)}`)
    }
  }
  for (const feature of doc.features as DrawingFeature[]) {
    switch (feature.kind) {
      case 'base_view':
        check(feature.base_view.sheet, `${feature.id} sheet`)
        break
      case 'projected_view':
        check(feature.projected_view.parent, `${feature.id} parent`)
        break
      case 'section_view':
        check(feature.section_view.parent, `${feature.id} parent`)
        break
      case 'detail_view':
        check(feature.detail_view.parent, `${feature.id} parent`)
        check(feature.detail_view.sheet, `${feature.id} sheet`)
        break
      case 'local_cut':
        check(feature.local_cut.view, `${feature.id} view`)
        break
      case 'note':
        check('sheet' in feature.note.attach ? feature.note.attach.sheet : feature.note.attach.view, `${feature.id} attach`)
        break
      case 'text':
        check('sheet' in feature.text.attach ? feature.text.attach.sheet : feature.text.attach.view, `${feature.id} attach`)
        break
      case 'dimension':
        check(feature.dimension.view, `${feature.id} view`)
        break
      case 'centre_mark':
        check(feature.centre_mark.view, `${feature.id} view`)
        break
      case 'sheet':
        break
    }
  }
  return problems
}

// The initial drawing carries every feature kind the mutation surface touches:
// a sheet, a base view, a section, a detail, a local cut, a note and a
// dimension.
function startSession(): DrawingSession {
  const opened = newDrawingSession({ seed: 1 })
  if (!opened.ok) throw new Error(opened.message)
  const session = opened.session
  const setup: DrawingMutation[] = [
    {
      type: 'add_base_view', id: 'v1', sheet: '@s1',
      source: { doc_id: 'part-demo', kind: 'part' },
      orientation: { named: 'front' }, at: [140, 160],
    },
    {
      type: 'add_section_view', id: 'v3', parent: '@v1',
      line: { type: 'at', orientation: 'vertical', position: 0 }, from: 'right', offset: 80,
    },
    {
      type: 'add_detail_view', id: 'v4', parent: '@v1',
      center: [0, 0], radius: 10, scale: [2, 1], sheet: '@s1', at: [330, 90],
    },
    {
      type: 'add_local_cut', id: 'c1', view: '@v1',
      boundary: [[-12, -8], [14, -10], [16, 9], [-10, 11]], depth: 2.5,
    },
    {
      type: 'add_note', id: 'n1', attach: { view: '@v1' },
      at: [0, -25], text: 'Deburr this edge.', leader: { at: [10, 0] },
    },
    {
      type: 'add_dimension', id: 'd1', view: '@v1', kind: 'linear', along: 'view_x',
      a: { ref: 'q1', role: 'mid' }, b: { ref: 'q2', role: 'mid' }, text_at: [0, -20],
    },
  ]
  for (const mutation of setup) {
    const result = session.execute(mutation)
    if (!result.ok) throw new Error(`start drawing refused ${mutation.type}: ${result.message}`)
  }
  const yaml = saveDrawingYaml(session.handle)
  session.dispose()
  // Reopen the authored start so the fuzz starts with an empty undo history.
  const reopened = openDrawingSession(yaml, { seed: 1 })
  if (!reopened.ok) throw new Error(`start drawing refused on open: ${reopened.message}`)
  const kinds = new Set(reopened.session.doc().features.map(feature => feature.kind))
  for (const kind of ['sheet', 'base_view', 'section_view', 'detail_view', 'local_cut', 'note', 'dimension'] as const) {
    if (!kinds.has(kind)) throw new Error(`start drawing lacks a ${kind}`)
  }
  return reopened.session
}

function runSeed(seed: number, steps: number): void {
  const session = startSession()
  try {
    const startDoc = structuredClone(session.doc())
    const rnd = makePrng(seed)
    let nextNumber = 0
    const nextId = (prefix: string): string => {
      nextNumber += 1
      return `f${prefix}${nextNumber}`
    }
    const undoStack: DrawingDoc[] = []
    const redoStack: DrawingDoc[] = []
    let timelineTop = structuredClone(startDoc)
    let landed = 0
    let refusals = 0

    const checkValid = (step: number): void => {
      const problems = documentProblems(session.doc())
      expect(problems, `seed ${seed} step ${step}`).toEqual([])
      expect(session.canUndo(), `seed ${seed} step ${step} canUndo`).toBe(undoStack.length > 0)
      expect(session.canRedo(), `seed ${seed} step ${step} canRedo`).toBe(redoStack.length > 0)
    }

    for (let step = 0; step < steps; step++) {
      const roll = rnd()
      if (roll < 0.15) {
        const before = structuredClone(session.doc())
        const moved = session.undo()
        if (undoStack.length === 0) {
          expect(moved, `seed ${seed} step ${step} empty undo`).toBe(false)
          expect(isDeepStrictEqual(session.doc(), before), `seed ${seed} step ${step} unchanged undo`).toBe(true)
        } else {
          expect(moved, `seed ${seed} step ${step} undo`).toBe(true)
          const expected = undoStack.pop()!
          redoStack.push(before)
          expect(isDeepStrictEqual(session.doc(), expected), `seed ${seed} step ${step} undo doc`).toBe(true)
        }
      } else if (roll < 0.30) {
        const before = structuredClone(session.doc())
        const moved = session.redo()
        if (redoStack.length === 0) {
          expect(moved, `seed ${seed} step ${step} empty redo`).toBe(false)
          expect(isDeepStrictEqual(session.doc(), before), `seed ${seed} step ${step} unchanged redo`).toBe(true)
        } else {
          expect(moved, `seed ${seed} step ${step} redo`).toBe(true)
          const expected = redoStack.pop()!
          undoStack.push(before)
          expect(isDeepStrictEqual(session.doc(), expected), `seed ${seed} step ${step} redo doc`).toBe(true)
        }
      } else {
        const mutation = randomMutation({ doc: session.doc(), rnd, nextId })
        const before = structuredClone(session.doc())
        const versionBefore = session.version()
        const result = session.execute(mutation)
        const context = `seed ${seed} step ${step} ${mutation.type}`
        if (!result.ok) {
          expect(result.code, context).toBe('refused')
          expect(result.message.length, context).toBeGreaterThan(0)
          expect(session.version(), context).toBe(versionBefore)
          expect(isDeepStrictEqual(session.doc(), before), context).toBe(true)
          refusals += 1
        } else if (session.version() !== versionBefore) {
          undoStack.push(before)
          redoStack.length = 0
          timelineTop = structuredClone(session.doc())
          landed += 1
        }
      }
      checkValid(step)
    }

    expect(landed, `seed ${seed} landed no mutation`).toBeGreaterThan(0)

    while (session.canUndo()) {
      const before = structuredClone(session.doc())
      expect(session.undo()).toBe(true)
      const expected = undoStack.pop()!
      redoStack.push(before)
      expect(isDeepStrictEqual(session.doc(), expected), `seed ${seed} undo-all`).toBe(true)
    }
    expect(undoStack).toHaveLength(0)
    expect(isDeepStrictEqual(session.doc(), startDoc), `seed ${seed} undo-all start`).toBe(true)
    while (session.canRedo()) {
      const before = structuredClone(session.doc())
      expect(session.redo()).toBe(true)
      const expected = redoStack.pop()!
      undoStack.push(before)
      expect(isDeepStrictEqual(session.doc(), expected), `seed ${seed} redo-all`).toBe(true)
    }
    expect(redoStack).toHaveLength(0)
    expect(isDeepStrictEqual(session.doc(), timelineTop), `seed ${seed} redo-all top`).toBe(true)

    const finalDoc = session.doc()
    const yaml = saveDrawingYaml(session.handle)
    const parsed = drawingYamlToJson(yaml)
    expect(parsed.ok, `seed ${seed} yaml: ${parsed.ok ? '' : parsed.message}`).toBe(true)
    const reopened = openDrawingSession(yaml)
    expect(reopened.ok, `seed ${seed} loader: ${reopened.ok ? '' : reopened.message}`).toBe(true)
    if (!reopened.ok) return
    try {
      expect(saveDrawingYaml(reopened.session.handle)).toBe(yaml)
      expect(reopened.session.doc().features.map(feature => feature.id))
        .toEqual(finalDoc.features.map(feature => feature.id))
      expect(isDeepStrictEqual(reopened.session.doc(), finalDoc), `seed ${seed} reopened doc`).toBe(true)
    } finally {
      reopened.session.dispose()
    }
    expect(refusals + landed).toBeGreaterThan(0)
  } finally {
    session.dispose()
  }
}

function seeds(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index)
}

describeWasm('drawing mutation fuzz', () => {
  beforeAll(() => {
    installDrawingWasm(wasm)
  })

  it.each(seeds(SEEDS))('seed %i mutates, undoes and reopens without a refusal', (seed) => {
    runSeed(seed, STEPS)
  })
})
