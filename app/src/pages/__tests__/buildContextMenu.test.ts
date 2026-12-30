import { describe, it, expect, vi } from 'vitest'
import { buildContextMenu, canManageFeature, canRenameFeature } from '@/pages/buildContextMenu'
import type { BuildContextMenuInput, BuildContextMenuCallbacks, NormalToTarget, RenameTarget } from '@/pages/buildContextMenu'
import type { ContextMenuItem } from '@/utils/contextMenuItem'
import type { PartFeature } from '@/types/cad'

function makeFeature(overrides: Partial<PartFeature> & { id: string; kind: string }): PartFeature {
  return overrides as PartFeature
}

function defaultInput(overrides?: Partial<BuildContextMenuInput>): BuildContextMenuInput {
  return {
    pos: [0, 0] as [number, number],
    targetId: undefined,
    targetPartId: null,
    hoveredSelectionId: null,
    hoveredFaceNormal: null,
    hoveredFaceCenter: null,
    selectedNormalTarget: null,
    surface: 'viewport',
    features: [],
    visibleFeatures: new Set(),
    activeSketchFeatureId: undefined,
    showConstraintTiles: true,
    partLabels: {},
    builtInIds: new Set(),
    hasDanglingContent: () => false,
    projectedTargetIds: [],
    visibleParts: undefined,
    visibilityTargets: null,
    suppressionTargets: null,
    deleteTargets: null,
    colorTargets: null,
    ...overrides,
  }
}

function defaultCallbacks(): BuildContextMenuCallbacks {
  return {
    onRebuild: () => {},
    onRemoveDanglingContent: () => {},
    onToggleSuppression: () => {},
    onExitSketch: () => {},
    onDeleteFeature: () => {},
    onDeletePart: () => {},
    onRequestRename: () => {},
    onNormalTo: () => {},
    onSetPartColorPopover: () => {},
    onToggleConstraintTiles: () => {},
    onExportPart: () => {},
    onSetVisibility: () => {},
    onSetSuppression: () => {},
    onDeleteTargets: () => {},
    onNewSketchOnPlane: () => {},
    onFreezeProjection: () => {},
  }
}

function findLabel(items: ContextMenuItem[], label: string) {
  return items.find(i => i.label === label)
}

function enabledLabels(items: ContextMenuItem[]) {
  return items.filter(i => !i.disabled).map(i => i.label)
}

const DANGLING = 'Remove dangling projections / duplicates / superfluous constraints'

const VIEWPORT_BOARD = [
  'New Sketch',
  'Normal to',
  'Rebuild',
  'Show',
  'Show all parts',
  'Color',
  'Export',
  'Suppress',
  'Rename',
  'Delete',
]

const TREE_BOARD = [
  'New Sketch',
  'Normal to',
  'Rebuild',
  'Show',
  'Suppress',
  'Rename',
  'Delete',
]

const PARTS_BOARD = [
  'Rebuild',
  'Hide',
  'Show all parts',
  'Color',
  'Export',
  'Rename',
  'Delete',
]

const SKETCH_BOARD = [
  'Exit Sketch',
  'Normal to',
  'Rename',
  'Hide Constraints',
  'Convert to fixed',
  'Break link (keep free)',
  'Make dimension driven',
  DANGLING,
  'Rebuild',
]

const planeAndSketch = [
  makeFeature({ id: 'plane1', kind: 'plane' }),
  makeFeature({ id: 'sketch1', kind: 'sketch' }),
]

describe('buildContextMenu board selection', () => {
  it('keeps the full viewport-board order for an empty viewport, with only Rebuild live', () => {
    const result = buildContextMenu(defaultInput(), defaultCallbacks())
    expect(result.items.map(i => i.label)).toEqual(VIEWPORT_BOARD)
    expect(enabledLabels(result.items)).toEqual(['Rebuild'])
    expect(findLabel(result.items, DANGLING)).toBeUndefined()
  })

  it('uses the explicit tree surface for a feature row, without Color, Export or cleanup', () => {
    const result = buildContextMenu(
      defaultInput({
        surface: 'tree',
        targetId: 'extrude1',
        features: [makeFeature({ id: 'extrude1', kind: 'extrude' })],
      }),
      defaultCallbacks(),
    )
    expect(result.items.map(i => i.label)).toEqual(TREE_BOARD)
    expect(findLabel(result.items, 'Color')).toBeUndefined()
    expect(findLabel(result.items, 'Export')).toBeUndefined()
    expect(findLabel(result.items, DANGLING)).toBeUndefined()
  })

  it('keeps New Sketch and Normal to as greyed slots on an extrude tree row', () => {
    const features = [makeFeature({ id: 'extrude1', kind: 'extrude' })]
    const extrude = buildContextMenu(
      defaultInput({ surface: 'tree', targetId: 'extrude1', features }),
      defaultCallbacks(),
    )
    expect(findLabel(extrude.items, 'New Sketch')!.disabled).toBe(true)
    expect(findLabel(extrude.items, 'Normal to')!.disabled).toBe(true)

    const plane = buildContextMenu(
      defaultInput({
        surface: 'tree',
        targetId: 'plane1',
        features: [makeFeature({ id: 'plane1', kind: 'plane' })],
      }),
      defaultCallbacks(),
    )
    expect(findLabel(plane.items, 'New Sketch')!.disabled).toBeFalsy()
    expect(findLabel(plane.items, 'Normal to')!.disabled).toBeFalsy()
  })

  it('lights the tree board of a built-in plane row and greys its management verbs', () => {
    // Every row opens this board, the built-in planes included: New Sketch,
    // Normal to and Hide are live while Suppress / Rename / Delete stay greyed
    // because a built-in has no author. The query the live slot carries is
    // pinned in the surface-target suite below.
    const features = [makeFeature({ id: 'Front', kind: 'plane' })]
    const result = buildContextMenu(
      defaultInput({
        surface: 'tree',
        targetId: 'Front',
        features,
        builtInIds: new Set(['Front']),
        visibleFeatures: new Set(['Front']),
      }),
      defaultCallbacks(),
    )
    expect(result.items.map(i => i.label)).toEqual([
      'New Sketch', 'Normal to', 'Rebuild', 'Hide', 'Suppress', 'Rename', 'Delete',
    ])
    expect(enabledLabels(result.items)).toEqual(['New Sketch', 'Normal to', 'Rebuild', 'Hide'])
  })

  it('gives the Origin the ordinary tree board with only Rebuild live', () => {
    // The Origin is a datum point with no eye, sketch surface or author, so
    // every slot on its board greys; the fixed list still holds them in place.
    const features = [makeFeature({ id: 'Origin', kind: 'origin' })]
    const result = buildContextMenu(
      defaultInput({
        surface: 'tree',
        targetId: 'Origin',
        features,
        builtInIds: new Set(['Origin']),
        visibleFeatures: new Set(['Origin']),
      }),
      defaultCallbacks(),
    )
    expect(result.items.map(i => i.label)).toEqual(TREE_BOARD)
    expect(enabledLabels(result.items)).toEqual(['Rebuild'])
  })

  it('uses the explicit parts surface for a Parts card row', () => {
    const result = buildContextMenu(
      defaultInput({ surface: 'parts', targetId: 'body:b1', partLabels: { b1: 'Part 1' } }),
      defaultCallbacks(),
    )
    expect(result.items.map(i => i.label)).toEqual(PARTS_BOARD)
    expect(enabledLabels(result.items)).toEqual(PARTS_BOARD.filter(label => label !== 'Show all parts'))
    expect(findLabel(result.items, 'New Sketch')).toBeUndefined()
    expect(findLabel(result.items, 'Suppress')).toBeUndefined()
    expect(findLabel(result.items, DANGLING)).toBeUndefined()
  })

  it('keeps the full sketch-board order for a viewport right-click during sketch edit', () => {
    const result = buildContextMenu(
      defaultInput({ features: planeAndSketch, activeSketchFeatureId: 'sketch1' }),
      defaultCallbacks(),
    )
    expect(result.items.map(i => i.label)).toEqual(SKETCH_BOARD)
  })

  it('shows the sketch board for a tree row of another feature during sketch edit', () => {
    const result = buildContextMenu(
      defaultInput({
        surface: 'tree',
        targetId: 'plane1',
        features: planeAndSketch,
        activeSketchFeatureId: 'sketch1',
      }),
      defaultCallbacks(),
    )
    expect(result.items.map(i => i.label)).toEqual(SKETCH_BOARD)
  })

  it('contains Edit in neither board', () => {
    const part = buildContextMenu(defaultInput(), defaultCallbacks())
    const sketch = buildContextMenu(
      defaultInput({ features: planeAndSketch, activeSketchFeatureId: 'sketch1' }),
      defaultCallbacks(),
    )
    expect([...part.items, ...sketch.items].map(i => i.label)).not.toContain('Edit')
  })

  // A fixed board is the whole point: a disable must never change the menu's
  // height or slot order, across every input shape the page can build.
  it('keeps a constant length for every board input', () => {
    const fixtures: Array<[BuildContextMenuInput, number]> = [
      [defaultInput(), VIEWPORT_BOARD.length],
      [defaultInput({ targetId: 'extrude1', features: [makeFeature({ id: 'extrude1', kind: 'extrude' })] }), VIEWPORT_BOARD.length],
      [defaultInput({ surface: 'tree', targetId: 'extrude1', features: [makeFeature({ id: 'extrude1', kind: 'extrude' })] }), TREE_BOARD.length],
      [defaultInput({ surface: 'parts', targetId: 'body:b1', partLabels: { b1: 'Body 1' } }), PARTS_BOARD.length],
      [defaultInput({ targetId: 'body:b1', partLabels: { b1: 'Body 1' } }), VIEWPORT_BOARD.length],
      [defaultInput({ targetPartId: 'b1', partLabels: { b1: 'Body 1' } }), VIEWPORT_BOARD.length],
      [defaultInput({
        targetPartId: 'b1',
        partLabels: { b1: 'Body 1' },
        hoveredSelectionId: '?faceQ',
        hoveredFaceNormal: [0, 0, 1],
        hoveredFaceCenter: [0, 0, 5],
      }), VIEWPORT_BOARD.length],
      [defaultInput({ hoveredSelectionId: '@builtin_plane_top', features: planeAndSketch }), VIEWPORT_BOARD.length],
      [defaultInput({ selectedNormalTarget: { kind: 'plane', featureId: 'plane1' }, features: planeAndSketch }), VIEWPORT_BOARD.length],
      [defaultInput({ hasDanglingContent: () => true }), VIEWPORT_BOARD.length],
      [defaultInput({ activeSketchFeatureId: 'sketch1' }), SKETCH_BOARD.length],
      [defaultInput({ activeSketchFeatureId: 'sketch1', features: planeAndSketch, showConstraintTiles: false }), SKETCH_BOARD.length],
      [defaultInput({ activeSketchFeatureId: 'sketch1', features: planeAndSketch, projectedTargetIds: ['entity:sketch1:e1'] }), SKETCH_BOARD.length],
      [defaultInput({ surface: 'tree', targetId: 'plane1', features: planeAndSketch, activeSketchFeatureId: 'sketch1' }), SKETCH_BOARD.length],
    ]
    for (const [fixture, length] of fixtures) {
      const { items } = buildContextMenu(fixture, defaultCallbacks())
      expect(items).toHaveLength(length)
    }
  })
})

describe('part board commands', () => {
  it('enables Rebuild, Hide, Suppress, Rename and Delete for a non-built-in sketch', () => {
    const features = [makeFeature({ id: 'sketch1', kind: 'sketch' })]
    const result = buildContextMenu(
      defaultInput({ targetId: 'sketch1', features, visibleFeatures: new Set(['sketch1']) }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Rebuild')!.disabled).toBeFalsy()
    expect(findLabel(result.items, 'Hide')!.disabled).toBeFalsy()
    expect(findLabel(result.items, 'Suppress')!.disabled).toBeFalsy()
    expect(findLabel(result.items, 'Rename')!.disabled).toBeFalsy()
    expect(findLabel(result.items, 'Delete')!.disabled).toBeFalsy()
  })

  it('greys Delete, Suppress and Rename for a built-in feature but keeps its eye', () => {
    const features = [makeFeature({ id: 'builtin_plane_front', kind: 'plane' })]
    const result = buildContextMenu(
      defaultInput({
        targetId: 'builtin_plane_front',
        features,
        builtInIds: new Set(['builtin_plane_front']),
        visibleFeatures: new Set(['builtin_plane_front']),
      }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Rebuild')!.disabled).toBeFalsy()
    // A built-in plane has an eye in the tree, so the menu keeps the same slot.
    expect(findLabel(result.items, 'Hide')!.disabled).toBeFalsy()
    expect(findLabel(result.items, 'Suppress')!.disabled).toBe(true)
    expect(findLabel(result.items, 'Rename')!.disabled).toBe(true)
    expect(findLabel(result.items, 'Delete')!.disabled).toBe(true)
  })

  it('reads a suppressed feature eye from its stored visibility, not the drawn set', () => {
    const shown = [makeFeature({ id: 'sketch1', kind: 'sketch', suppressed: true, visible: true })]
    const shownMenu = buildContextMenu(
      defaultInput({ targetId: 'sketch1', features: shown }),
      defaultCallbacks(),
    )
    expect(findLabel(shownMenu.items, 'Hide')).toBeTruthy()
    expect(findLabel(shownMenu.items, 'Show')).toBeUndefined()

    const hidden = [makeFeature({ id: 'sketch1', kind: 'sketch', suppressed: true, visible: false })]
    const hiddenMenu = buildContextMenu(
      defaultInput({ targetId: 'sketch1', features: hidden }),
      defaultCallbacks(),
    )
    expect(findLabel(hiddenMenu.items, 'Show')).toBeTruthy()
    expect(findLabel(hiddenMenu.items, 'Hide')).toBeUndefined()
  })

  it('contains Hide, Color, Export and Rename for a body target, and greys the feature verbs', () => {
    const result = buildContextMenu(
      defaultInput({ targetId: 'body:abc123', partLabels: { abc123: 'MyPart' } }),
      defaultCallbacks(),
    )
    expect(result.items.map(i => i.label)).toEqual([
      'New Sketch', 'Normal to', 'Rebuild', 'Hide', 'Show all parts', 'Color', 'Export', 'Suppress', 'Rename', 'Delete',
    ])
    expect(enabledLabels(result.items)).toEqual(['Rebuild', 'Hide', 'Color', 'Export', 'Rename'])
    expect(findLabel(result.items, 'New Sketch')!.disabled).toBe(true)
    expect(findLabel(result.items, 'Normal to')!.disabled).toBe(true)
    expect(findLabel(result.items, 'Suppress')!.disabled).toBe(true)
    expect(findLabel(result.items, 'Delete')!.disabled).toBe(true)
  })

  it('names no body in any menu label', () => {
    const part = buildContextMenu(
      defaultInput({ targetId: 'body:abc123', partLabels: { abc123: 'MyPart' } }),
      defaultCallbacks(),
    )
    const feature = buildContextMenu(defaultInput(), defaultCallbacks())
    const labels = [...part.items, ...feature.items].map(i => i.label)
    expect(labels.filter(label => /\bbod(?:y|ies)\b/i.test(label))).toEqual([])
  })

  it('shows Hide for a visible body and asks for the body to be set hidden', () => {
    const seen: Array<{ parts: string[]; visible: boolean }> = []
    const callbacks = defaultCallbacks()
    callbacks.onSetVisibility = (targets, visible) => { seen.push({ parts: targets.parts, visible }) }
    for (const visibleParts of [undefined, new Set(['abc123'])]) {
      const result = buildContextMenu(
        defaultInput({ targetId: 'body:abc123', partLabels: { abc123: 'MyPart' }, visibleParts }),
        callbacks,
      )
      expect(findLabel(result.items, 'Hide')).toBeTruthy()
      findLabel(result.items, 'Hide')!.onClick()
      expect(seen).toEqual([{ parts: ['abc123'], visible: false }])
      seen.length = 0
    }
  })

  it('shows Show for a hidden body and asks for the body to be set visible', () => {
    const seen: Array<{ parts: string[]; visible: boolean }> = []
    const callbacks = defaultCallbacks()
    callbacks.onSetVisibility = (targets, visible) => { seen.push({ parts: targets.parts, visible }) }
    const result = buildContextMenu(
      defaultInput({
        targetId: 'body:abc123',
        partLabels: { abc123: 'MyPart' },
        visibleParts: new Set(),
      }),
      callbacks,
    )
    expect(findLabel(result.items, 'Show')).toBeTruthy()
    findLabel(result.items, 'Show')!.onClick()
    expect(seen).toEqual([{ parts: ['abc123'], visible: true }])
  })

  it('exports a body, falling back to the part number when it has no label', () => {
    const seen: [string, string][] = []
    const callbacks = defaultCallbacks()
    callbacks.onExportPart = (partId, name) => { seen.push([partId, name]) }
    const result = buildContextMenu(defaultInput({ targetId: 'body:b1' }), callbacks)
    findLabel(result.items, 'Export')!.onClick()
    expect(seen).toEqual([['b1', 'part 1']])
  })

  it('opens the color popover on the body at the click point', () => {
    const seen: { partId: string; position: [number, number] }[] = []
    const callbacks = defaultCallbacks()
    callbacks.onSetPartColorPopover = opts => {
      if (opts) seen.push(opts)
    }
    const result = buildContextMenu(
      defaultInput({ targetId: 'body:b1', pos: [12, 34] }),
      callbacks,
    )
    findLabel(result.items, 'Color')!.onClick()
    expect(seen).toEqual([{ partId: 'b1', position: [12, 34] }])
  })

  it('offers Unsuppress for a suppressed feature and toggles it off', () => {
    const seen: [string, boolean][] = []
    const callbacks = defaultCallbacks()
    callbacks.onToggleSuppression = (id, suppressed) => { seen.push([id, suppressed]) }
    const features = [makeFeature({ id: 'f1', kind: 'extrude', suppressed: true })]
    const result = buildContextMenu(defaultInput({ targetId: 'f1', features }), callbacks)
    const item = findLabel(result.items, 'Unsuppress')
    expect(item).toBeTruthy()
    item!.onClick()
    expect(seen).toEqual([['f1', false]])
  })

  it('offers Suppress for an active feature and toggles it on', () => {
    const seen: [string, boolean][] = []
    const callbacks = defaultCallbacks()
    callbacks.onToggleSuppression = (id, suppressed) => { seen.push([id, suppressed]) }
    const features = [makeFeature({ id: 'f1', kind: 'extrude' })]
    const result = buildContextMenu(defaultInput({ targetId: 'f1', features }), callbacks)
    const item = findLabel(result.items, 'Suppress')
    expect(item).toBeTruthy()
    item!.onClick()
    expect(seen).toEqual([['f1', true]])
  })

  it('enables New Sketch, Normal to, Hide, Suppress, Rename and Delete for a user plane', () => {
    const features = [makeFeature({ id: 'plane1', kind: 'plane' })]
    const result = buildContextMenu(
      defaultInput({ targetId: 'plane1', features, visibleFeatures: new Set(['plane1']) }),
      defaultCallbacks(),
    )
    expect(enabledLabels(result.items)).toEqual([
      'New Sketch', 'Normal to', 'Rebuild', 'Hide', 'Suppress', 'Rename', 'Delete',
    ])
  })

  it('shows Show instead of Hide when a plane is not visible', () => {
    const features = [makeFeature({ id: 'plane1', kind: 'plane' })]
    const result = buildContextMenu(
      defaultInput({ targetId: 'plane1', features, visibleFeatures: new Set() }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Show')).toBeTruthy()
    expect(findLabel(result.items, 'Show')!.disabled).toBeFalsy()
    expect(findLabel(result.items, 'Hide')).toBeUndefined()
  })

  it('offers Hide for a helix, which is reference geometry like a sketch', () => {
    const features = [makeFeature({ id: 'hx1', kind: 'helix', helix: {} })]
    const seen: string[] = []
    const callbacks = defaultCallbacks()
    callbacks.onSetVisibility = (targets, visible) => { seen.push(`${targets.features.join(',')}:${visible}`) }
    const result = buildContextMenu(
      defaultInput({ targetId: 'hx1', features, visibleFeatures: new Set(['hx1']) }),
      callbacks,
    )
    const hide = findLabel(result.items, 'Hide')!
    expect(hide.disabled).toBeFalsy()
    hide.onClick()
    expect(seen).toEqual(['hx1:false'])
  })

  it('greys Hide on a sweep tree row when the caller supplies no resolved targets', () => {
    // A body-producing feature owns no eye of its own: the page maps it to the
    // parts it made. Only the direct caller that supplies no targets gets the
    // greyed slot, which is what keeps this board's fixture honest.
    const features = [makeFeature({ id: 'sw1', kind: 'sweep', sweep: { sketch: '$sk1', path: '$hx1' } })]
    const seen: string[] = []
    const callbacks = defaultCallbacks()
    callbacks.onSetVisibility = (targets, visible) => { seen.push(`${targets.parts.join(',')}:${visible}`) }
    const result = buildContextMenu(
      defaultInput({ targetId: 'sw1', features, visibleFeatures: new Set(['sw1']) }),
      callbacks,
    )
    const show = findLabel(result.items, 'Show')!
    expect(show.disabled).toBe(true)
    show.onClick()
    expect(seen).toEqual([])
  })

  it('offers Hide on a sketch tree row', () => {
    const features = [makeFeature({ id: 'sk1', kind: 'sketch' })]
    const seen: string[] = []
    const callbacks = defaultCallbacks()
    callbacks.onSetVisibility = (targets, visible) => { seen.push(`${targets.features.join(',')}:${visible}`) }
    const result = buildContextMenu(
      defaultInput({ targetId: 'sk1', features, visibleFeatures: new Set(['sk1']) }),
      callbacks,
    )
    const hide = findLabel(result.items, 'Hide')!
    expect(hide.disabled).toBeFalsy()
    hide.onClick()
    expect(seen).toEqual(['sk1:false'])
  })

  it('requests a body rename carrying the current label', () => {
    const seen: RenameTarget[] = []
    const callbacks = defaultCallbacks()
    callbacks.onRequestRename = t => { seen.push(t) }
    const result = buildContextMenu(
      defaultInput({ targetId: 'body:b1', partLabels: { b1: 'Part1' } }),
      callbacks,
    )
    findLabel(result.items, 'Rename')!.onClick()
    expect(seen).toEqual([{ kind: 'body', id: 'b1', currentName: 'Part1' }])
  })

  // An unlabelled part is named by its number, which is what the user sees in
  // the tree.
  it('falls back to the part number when the body carries no label', () => {
    const seen: RenameTarget[] = []
    const callbacks = defaultCallbacks()
    callbacks.onRequestRename = t => { seen.push(t) }
    const result = buildContextMenu(defaultInput({ targetId: 'body:b1' }), callbacks)
    findLabel(result.items, 'Rename')!.onClick()
    expect(seen[0].currentName).toBe('part 1')
  })

  it('requests a feature rename carrying the current label', () => {
    const seen: RenameTarget[] = []
    const callbacks = defaultCallbacks()
    callbacks.onRequestRename = t => { seen.push(t) }
    const result = buildContextMenu(
      defaultInput({
        targetId: 'sketch1',
        features: [makeFeature({ id: 'sketch1', kind: 'sketch', label: 'Sketch A' })],
      }),
      callbacks,
    )
    findLabel(result.items, 'Rename')!.onClick()
    expect(seen).toEqual([{ kind: 'feature', id: 'sketch1', currentName: 'Sketch A' }])
  })

  it('calls onDeleteFeature when Delete is clicked', () => {
    const seen: string[] = []
    const callbacks = defaultCallbacks()
    callbacks.onDeleteFeature = id => { seen.push(id) }
    const features = [makeFeature({ id: 'f1', kind: 'extrude' })]
    const result = buildContextMenu(defaultInput({ targetId: 'f1', features }), callbacks)
    findLabel(result.items, 'Delete')!.onClick()
    expect(seen).toEqual(['f1'])
  })

  it('calls onRebuild when Rebuild is clicked', () => {
    let called = false
    const callbacks = defaultCallbacks()
    callbacks.onRebuild = () => { called = true }
    const result = buildContextMenu(defaultInput(), callbacks)
    findLabel(result.items, 'Rebuild')!.onClick()
    expect(called).toBe(true)
  })
})

// A viewport body is resolved from the hover and then the selection, and it
// never outranks the face the same pointer sits on for New Sketch / Normal to:
// a face hover gives both a surface target and a body target.
describe('part board viewport body target', () => {
  it('aims the surface items at the hovered face and the body items at its body', () => {
    const seen: string[] = []
    const callbacks = defaultCallbacks()
    callbacks.onNewSketchOnPlane = query => { seen.push(`sketch:${query}`) }
    callbacks.onNormalTo = target => {
      if (target.kind === 'face') seen.push(`face:${target.normal.join(',')}:${target.center.join(',')}`)
    }
    callbacks.onSetVisibility = (targets, visible) => { seen.push(`visibility:${targets.parts.join(',')}:${visible}`) }
    callbacks.onSetPartColorPopover = opts => { seen.push(`color:${opts?.partId}`) }
    callbacks.onExportPart = (partId, name) => { seen.push(`export:${partId}:${name}`) }
    const result = buildContextMenu(
      defaultInput({
        targetPartId: 'body-1',
        partLabels: { 'body-1': 'Body One' },
        orderedPartIds: ['body-1'],
        hoveredSelectionId: '?faceQ',
        hoveredFaceNormal: [0, 0, 1],
        hoveredFaceCenter: [0, 0, 5],
      }),
      callbacks,
    )
    expect(findLabel(result.items, 'New Sketch')!.disabled).toBeFalsy()
    expect(findLabel(result.items, 'Normal to')!.disabled).toBeFalsy()
    expect(findLabel(result.items, 'Hide')!.disabled).toBeFalsy()
    expect(findLabel(result.items, 'Color')!.disabled).toBeFalsy()
    expect(findLabel(result.items, 'Export')!.disabled).toBeFalsy()

    findLabel(result.items, 'New Sketch')!.onClick()
    findLabel(result.items, 'Normal to')!.onClick()
    findLabel(result.items, 'Hide')!.onClick()
    findLabel(result.items, 'Color')!.onClick()
    findLabel(result.items, 'Export')!.onClick()
    expect(seen).toEqual([
      'sketch:?faceQ',
      'face:0,0,1:0,0,5',
      'visibility:body-1:false',
      'color:body-1',
      'export:body-1:Body One',
    ])
  })

  it('greys the body commands when no single body is resolved', () => {
    const result = buildContextMenu(defaultInput({ targetPartId: null }), defaultCallbacks())
    expect(findLabel(result.items, 'Show')!.disabled).toBe(true)
    expect(findLabel(result.items, 'Color')!.disabled).toBe(true)
    expect(findLabel(result.items, 'Export')!.disabled).toBe(true)
    expect(findLabel(result.items, 'Rename')!.disabled).toBe(true)
  })

  it('greys Hide on an extrude tree row when the caller supplies no resolved targets', () => {
    // A tree row names a feature, so the body fallback does not apply; the page
    // now always supplies selection-resolved targets, so this is the direct
    // caller's one-item fallback: no feature eye leaves the slot greyed.
    const features = [makeFeature({ id: 'extrude1', kind: 'extrude' })]
    const seen: string[] = []
    const callbacks = defaultCallbacks()
    callbacks.onSetVisibility = (targets, visible) => { seen.push(`part:${targets.parts.join(',')}:${visible}`) }
    const result = buildContextMenu(
      defaultInput({
        targetId: 'extrude1',
        targetPartId: 'body-1',
        features,
        visibleFeatures: new Set(['extrude1']),
      }),
      callbacks,
    )
    expect(findLabel(result.items, 'Color')!.disabled).toBe(true)
    expect(findLabel(result.items, 'Export')!.disabled).toBe(true)
    const show = findLabel(result.items, 'Show')!
    expect(show.disabled).toBe(true)
    show.onClick()
    expect(seen).toEqual([])
  })
})

// A flat face is a sketch surface, like a plane.
describe('part board surface target', () => {
  it('offers New Sketch on a user-defined plane, keyed by its feature query', () => {
    const features = [makeFeature({ id: 'plane1', kind: 'plane' })]
    let plane: string | undefined
    const callbacks = defaultCallbacks()
    callbacks.onNewSketchOnPlane = (p) => { plane = p }
    const result = buildContextMenu(defaultInput({ targetId: 'plane1', features }), callbacks)
    findLabel(result.items, 'New Sketch')!.onClick()
    expect(plane).toBe('@plane1')
  })

  it('offers New Sketch on a built-in plane, keyed by its builtin query', () => {
    const features = [makeFeature({ id: 'Front', kind: 'plane' })]
    let plane: string | undefined
    const callbacks = defaultCallbacks()
    callbacks.onNewSketchOnPlane = (p) => { plane = p }
    const result = buildContextMenu(
      defaultInput({ targetId: 'Front', features, builtInIds: new Set(['Front']) }),
      callbacks,
    )
    findLabel(result.items, 'New Sketch')!.onClick()
    expect(plane).toBe('@builtin_plane_front')
  })

  it('never offers New Sketch or Normal to for a mistyped origin', () => {
    // A document may mistype the Origin as kind `plane`; neither the tree row
    // nor a hover of its marker may bind a sketch to `@builtin_origin`. The row
    // door used to carry this guard before every row opened a board.
    const features = [makeFeature({ id: 'Origin', kind: 'plane' })]
    const builtInIds = new Set(['Origin'])
    const tree = buildContextMenu(
      defaultInput({ surface: 'tree', targetId: 'Origin', features, builtInIds }),
      defaultCallbacks(),
    )
    expect(findLabel(tree.items, 'New Sketch')!.disabled).toBe(true)
    expect(findLabel(tree.items, 'Normal to')!.disabled).toBe(true)

    const hovered = buildContextMenu(
      defaultInput({ hoveredSelectionId: '@builtin_origin', features, builtInIds }),
      defaultCallbacks(),
    )
    expect(findLabel(hovered.items, 'New Sketch')!.disabled).toBe(true)
    expect(findLabel(hovered.items, 'Normal to')!.disabled).toBe(true)
  })

  it('offers New Sketch when a plane is hovered in the viewport', () => {
    const features = [makeFeature({ id: 'Top', kind: 'plane' })]
    let plane: string | undefined
    const callbacks = defaultCallbacks()
    callbacks.onNewSketchOnPlane = (p) => { plane = p }
    const result = buildContextMenu(
      defaultInput({
        hoveredSelectionId: '@builtin_plane_top',
        features,
        builtInIds: new Set(['Top']),
      }),
      callbacks,
    )
    expect(enabledLabels(result.items)).toEqual(['New Sketch', 'Normal to', 'Rebuild'])
    findLabel(result.items, 'New Sketch')!.onClick()
    expect(plane).toBe('@builtin_plane_top')
  })

  it('greys New Sketch for a hovered id that is no plane', () => {
    const features = [makeFeature({ id: 'sketch1', kind: 'sketch' })]
    const result = buildContextMenu(
      defaultInput({ hoveredSelectionId: '@sketch1', features }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'New Sketch')!.disabled).toBe(true)
  })

  it('greys New Sketch on a sketch target', () => {
    const features = [makeFeature({ id: 'sketch1', kind: 'sketch' })]
    const result = buildContextMenu(
      defaultInput({ targetId: 'sketch1', features }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'New Sketch')!.disabled).toBe(true)
  })

  it('never makes a sketch a surface target on the boards outside sketch edit', () => {
    const features = [makeFeature({ id: 'sketch1', kind: 'sketch' })]
    const inputs: BuildContextMenuInput[] = [
      defaultInput({ hoveredSelectionId: '@sketch1', features }),
      defaultInput({ targetId: 'sketch1', features }),
      defaultInput({ surface: 'tree', targetId: 'sketch1', features }),
      defaultInput({ selectedNormalTarget: null, features }),
    ]
    for (const input of inputs) {
      const result = buildContextMenu(input, defaultCallbacks())
      expect(findLabel(result.items, 'New Sketch')!.disabled).toBe(true)
      expect(findLabel(result.items, 'Normal to')!.disabled).toBe(true)
    }
  })

  it('enables New Sketch and Normal to when a hovered surface is present', () => {
    const result = buildContextMenu(
      defaultInput({
        hoveredSelectionId: 'face:xyz',
        hoveredFaceNormal: [0, 0, 1],
        hoveredFaceCenter: [1, 2, 3],
      }),
      defaultCallbacks(),
    )
    expect(enabledLabels(result.items)).toEqual(['New Sketch', 'Normal to', 'Rebuild'])
  })

  it('passes the hovered face normal and center to onNormalTo', () => {
    let target: NormalToTarget | undefined
    const callbacks = defaultCallbacks()
    callbacks.onNormalTo = t => { target = t }
    const result = buildContextMenu(
      defaultInput({
        hoveredSelectionId: 'face:xyz',
        hoveredFaceNormal: [0, 1, 0],
        hoveredFaceCenter: [1, 2, 3],
      }),
      callbacks,
    )
    findLabel(result.items, 'Normal to')!.onClick()
    expect(target).toEqual({ kind: 'face', query: 'face:xyz', normal: [0, 1, 0], center: [1, 2, 3] })
  })

  it('offers Normal to on a plane hovered in the viewport, keyed by feature id', () => {
    const features = [makeFeature({ id: 'Top', kind: 'plane' })]
    let target: NormalToTarget | undefined
    const callbacks = defaultCallbacks()
    callbacks.onNormalTo = t => { target = t }
    const result = buildContextMenu(
      defaultInput({
        hoveredSelectionId: '@builtin_plane_top',
        features,
        builtInIds: new Set(['Top']),
      }),
      callbacks,
    )
    findLabel(result.items, 'Normal to')!.onClick()
    expect(target).toEqual({ kind: 'plane', featureId: 'Top', query: '@builtin_plane_top' })
  })

  it('offers Normal to on a plane targeted in the feature tree', () => {
    const features = [makeFeature({ id: 'plane1', kind: 'plane' })]
    let target: NormalToTarget | undefined
    const callbacks = defaultCallbacks()
    callbacks.onNormalTo = t => { target = t }
    const result = buildContextMenu(defaultInput({ targetId: 'plane1', features }), callbacks)
    findLabel(result.items, 'Normal to')!.onClick()
    expect(target).toEqual({ kind: 'plane', featureId: 'plane1', query: '@plane1' })
  })

  it('lets a feature-tree target win over a stale viewport hover', () => {
    const features = [
      makeFeature({ id: 'plane1', kind: 'plane' }),
      makeFeature({ id: 'sketch1', kind: 'sketch' }),
    ]
    const result = buildContextMenu(
      defaultInput({
        targetId: 'sketch1',
        hoveredSelectionId: '@plane1',
        hoveredFaceNormal: [0, 0, 1],
        hoveredFaceCenter: [1, 2, 3],
        features,
        visibleFeatures: new Set(['sketch1']),
      }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Delete')!.disabled).toBeFalsy()
    expect(findLabel(result.items, 'Normal to')!.disabled).toBe(true)
    expect(findLabel(result.items, 'New Sketch')!.disabled).toBe(true)
  })

  it('greys Normal to on a sketch target', () => {
    const features = [makeFeature({ id: 'sketch1', kind: 'sketch' })]
    const result = buildContextMenu(
      defaultInput({ targetId: 'sketch1', features }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Normal to')!.disabled).toBe(true)
  })

  it('offers New Sketch and Normal to for one selected plane, keyed by its feature id', () => {
    let target: NormalToTarget | undefined
    const callbacks = defaultCallbacks()
    callbacks.onNormalTo = t => { target = t }
    const result = buildContextMenu(
      defaultInput({ features: planeAndSketch, selectedNormalTarget: { kind: 'plane', featureId: 'plane1' } }),
      callbacks,
    )
    expect(enabledLabels(result.items)).toEqual(['New Sketch', 'Normal to', 'Rebuild'])
    findLabel(result.items, 'Normal to')!.onClick()
    expect(target).toEqual({ kind: 'plane', featureId: 'plane1', query: '@plane1' })
  })

  it('offers Normal to for one selected planar face with its resolved frame', () => {
    let target: NormalToTarget | undefined
    const callbacks = defaultCallbacks()
    callbacks.onNormalTo = t => { target = t }
    const result = buildContextMenu(
      defaultInput({ selectedNormalTarget: { kind: 'face', query: '?faceQ', normal: [1, 0, 0], center: [4, 5, 6] } }),
      callbacks,
    )
    findLabel(result.items, 'Normal to')!.onClick()
    expect(target).toEqual({ kind: 'face', query: '?faceQ', normal: [1, 0, 0], center: [4, 5, 6] })
  })

  it('lets a hovered face win over a different selected plane', () => {
    const seen: string[] = []
    const callbacks = defaultCallbacks()
    callbacks.onNormalTo = target => { seen.push(target.kind) }
    const result = buildContextMenu(
      defaultInput({
        features: planeAndSketch,
        hoveredSelectionId: '?face',
        hoveredFaceNormal: [0, 0, 1],
        hoveredFaceCenter: [0, 0, 0],
        selectedNormalTarget: { kind: 'plane', featureId: 'plane1' },
      }),
      callbacks,
    )
    expect(enabledLabels(result.items)).toEqual(['New Sketch', 'Normal to', 'Rebuild'])
    findLabel(result.items, 'Normal to')!.onClick()
    expect(seen).toEqual(['face'])
  })

  it('offers New Sketch then Normal to on a hovered flat face, keyed by its query', () => {
    let plane: string | undefined
    const callbacks = defaultCallbacks()
    callbacks.onNewSketchOnPlane = (p) => { plane = p }
    const result = buildContextMenu(
      defaultInput({ hoveredSelectionId: '?faceQ', hoveredFaceNormal: [0, 0, 1], hoveredFaceCenter: [0, 0, 5] }),
      callbacks,
    )
    expect(enabledLabels(result.items)).toEqual(['New Sketch', 'Normal to', 'Rebuild'])
    findLabel(result.items, 'New Sketch')!.onClick()
    // The unchanged selection query: what the sketch plane pick field stores.
    expect(plane).toBe('?faceQ')
  })

  it('offers New Sketch then Normal to on a selected flat face, keyed by its query', () => {
    let plane: string | undefined
    const callbacks = defaultCallbacks()
    callbacks.onNewSketchOnPlane = (p) => { plane = p }
    const result = buildContextMenu(
      defaultInput({ selectedNormalTarget: { kind: 'face', query: '?faceQ', normal: [0, 0, 1], center: [0, 0, 5] } }),
      callbacks,
    )
    expect(enabledLabels(result.items)).toEqual(['New Sketch', 'Normal to', 'Rebuild'])
    findLabel(result.items, 'New Sketch')!.onClick()
    expect(plane).toBe('?faceQ')
  })

  it('greys both surface items on a hovered curved face, which carries no face frame', () => {
    // Hover leaves the frame null for a non-flat face (planarFaceFrame).
    const result = buildContextMenu(
      defaultInput({ hoveredSelectionId: '?cylinderQ', hoveredFaceNormal: null, hoveredFaceCenter: null }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Normal to')!.disabled).toBe(true)
    expect(findLabel(result.items, 'New Sketch')!.disabled).toBe(true)
  })

  it('does not fall back to a selected plane under a hovered curved face', () => {
    // The hover wins even though it offers neither item, so the selection
    // must not leak a Normal to for the plane.
    const result = buildContextMenu(
      defaultInput({
        features: planeAndSketch,
        hoveredSelectionId: '?cylinderQ',
        hoveredFaceNormal: null,
        hoveredFaceCenter: null,
        selectedNormalTarget: { kind: 'plane', featureId: 'plane1' },
      }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Normal to')!.disabled).toBe(true)
    expect(findLabel(result.items, 'New Sketch')!.disabled).toBe(true)
    expect(findLabel(result.items, 'Rebuild')!.disabled).toBeFalsy()
  })

  it('greys Normal to when the selection resolves to nothing', () => {
    // Two faces, an edge or a curved face all reach here as a null target.
    const result = buildContextMenu(defaultInput({ selectedNormalTarget: null }), defaultCallbacks())
    expect(findLabel(result.items, 'Normal to')!.disabled).toBe(true)
  })

  it('ignores the selection on a feature-tree right-click', () => {
    const result = buildContextMenu(
      defaultInput({
        targetId: 'sketch1',
        features: planeAndSketch,
        selectedNormalTarget: { kind: 'plane', featureId: 'plane1' },
      }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Normal to')!.disabled).toBe(true)
  })

  it('greys New Sketch and Normal to on a hovered curved face without leaking a stale selection', () => {
    const newSketch = vi.fn()
    const align = vi.fn()
    const callbacks = defaultCallbacks()
    callbacks.onNewSketchOnPlane = newSketch
    callbacks.onNormalTo = align
    const result = buildContextMenu(
      defaultInput({
        features: [makeFeature({ id: 'plane1', kind: 'plane' })],
        hoveredSelectionId: '?cylinderQ',
        hoveredFaceNormal: null,
        hoveredFaceCenter: null,
        selectedNormalTarget: { kind: 'plane', featureId: 'plane1' },
      }),
      callbacks,
    )
    expect(findLabel(result.items, 'New Sketch')!.disabled).toBe(true)
    expect(findLabel(result.items, 'Normal to')!.disabled).toBe(true)
    // A disabled slot must not fire through the stale selected plane.
    findLabel(result.items, 'New Sketch')!.onClick()
    findLabel(result.items, 'Normal to')!.onClick()
    expect(newSketch).not.toHaveBeenCalled()
    expect(align).not.toHaveBeenCalled()
  })
})

describe('sketch board commands', () => {
  it('keeps Exit Sketch, Normal to, the Sketch Rename and the constraint toggle live', () => {
    const result = buildContextMenu(
      defaultInput({ features: planeAndSketch, visibleFeatures: new Set(['sketch1']), activeSketchFeatureId: 'sketch1' }),
      defaultCallbacks(),
    )
    expect(enabledLabels(result.items)).toEqual([
      'Exit Sketch',
      'Normal to',
      'Rename',
      'Hide Constraints',
      'Rebuild',
    ])
  })

  it('has one Normal to and no separate Normal to sketch slot', () => {
    const result = buildContextMenu(
      defaultInput({ features: planeAndSketch, activeSketchFeatureId: 'sketch1' }),
      defaultCallbacks(),
    )
    expect(result.items.filter(i => i.label === 'Normal to')).toHaveLength(1)
    expect(findLabel(result.items, 'Normal to sketch')).toBeUndefined()
  })

  it('puts the open-sketch Rename after Normal to and before the constraint toggle', () => {
    const result = buildContextMenu(
      defaultInput({ features: planeAndSketch, visibleFeatures: new Set(['sketch1']), activeSketchFeatureId: 'sketch1' }),
      defaultCallbacks(),
    )
    const labels = result.items.map(i => i.label)
    expect(labels.indexOf('Rename')).toBe(labels.indexOf('Normal to') + 1)
    expect(labels.indexOf('Hide Constraints')).toBe(labels.indexOf('Rename') + 1)
  })

  it('requests a feature rename of the open sketch, named as the tree shows it', () => {
    const seen: RenameTarget[] = []
    const callbacks = defaultCallbacks()
    callbacks.onRequestRename = t => { seen.push(t) }
    const features = [
      ...planeAndSketch.slice(0, 1),
      makeFeature({ id: 'sketch1', kind: 'sketch', label: 'Profile' }),
    ]
    const result = buildContextMenu(
      defaultInput({ features, visibleFeatures: new Set(['sketch1']), activeSketchFeatureId: 'sketch1' }),
      callbacks,
    )
    const item = findLabel(result.items, 'Rename')!
    expect(item.disabled).toBeFalsy()
    item.onClick()
    expect(seen).toEqual([{ kind: 'feature', id: 'sketch1', currentName: 'Profile' }])
  })

  it('greys the open-sketch Rename when that id is built in', () => {
    const result = buildContextMenu(
      defaultInput({ activeSketchFeatureId: 'Top', builtInIds: new Set(['Top']) }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Rename')!.disabled).toBe(true)
  })

  it('offers neither Hide nor Show for the edited sketch, visible or not', () => {
    const visibilityStates: Set<string>[] = [new Set(['sketch1']), new Set()]
    for (const visibleFeatures of visibilityStates) {
      const result = buildContextMenu(
        defaultInput({ features: planeAndSketch, visibleFeatures, activeSketchFeatureId: 'sketch1' }),
        defaultCallbacks(),
      )
      expect(findLabel(result.items, 'Hide')).toBeUndefined()
      expect(findLabel(result.items, 'Show')).toBeUndefined()
    }
  })

  it('offers neither Hide nor Show when a tree row is clicked during the edit', () => {
    const result = buildContextMenu(
      defaultInput({
        surface: 'tree',
        targetId: 'plane1',
        features: planeAndSketch,
        visibleFeatures: new Set(['plane1', 'sketch1']),
        activeSketchFeatureId: 'sketch1',
      }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Hide')).toBeUndefined()
    expect(findLabel(result.items, 'Show')).toBeUndefined()
  })

  it('names the edited sketch on Normal to despite a hovered plane, face or plane tree row', () => {
    const fixtures: BuildContextMenuInput[] = [
      defaultInput({
        features: planeAndSketch,
        activeSketchFeatureId: 'sketch1',
        hoveredSelectionId: '@plane1',
      }),
      defaultInput({
        features: planeAndSketch,
        activeSketchFeatureId: 'sketch1',
        hoveredSelectionId: '?faceQ',
        hoveredFaceNormal: [0, 0, 1],
        hoveredFaceCenter: [0, 0, 5],
      }),
      defaultInput({
        surface: 'tree',
        targetId: 'plane1',
        features: planeAndSketch,
        activeSketchFeatureId: 'sketch1',
      }),
    ]
    for (const input of fixtures) {
      let target: NormalToTarget | undefined
      const callbacks = defaultCallbacks()
      callbacks.onNormalTo = t => { target = t }
      const result = buildContextMenu(input, callbacks)
      const item = findLabel(result.items, 'Normal to')!
      expect(item.disabled).toBeFalsy()
      expect(findLabel(result.items, 'New Sketch')).toBeUndefined()
      item.onClick()
      expect(target).toEqual({ kind: 'sketch' })
    }
  })

  it('ignores a selected plane during sketch edit', () => {
    const result = buildContextMenu(
      defaultInput({
        features: planeAndSketch,
        activeSketchFeatureId: 'sketch1',
        selectedNormalTarget: { kind: 'plane', featureId: 'plane1' },
      }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Normal to')!.disabled).toBeFalsy()
  })

  it('offers Normal to for the edited sketch on a viewport right-click in sketch edit', () => {
    let target: NormalToTarget | undefined
    const callbacks = defaultCallbacks()
    callbacks.onNormalTo = t => { target = t }
    const result = buildContextMenu(
      defaultInput({ features: planeAndSketch, activeSketchFeatureId: 'sketch1' }),
      callbacks,
    )
    findLabel(result.items, 'Normal to')!.onClick()
    expect(target).toEqual({ kind: 'sketch' })
  })

  it('contains the Hide Constraints toggle during sketch edit', () => {
    const result = buildContextMenu(
      defaultInput({ activeSketchFeatureId: 'sketch1', showConstraintTiles: true }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Hide Constraints')!.disabled).toBeFalsy()
    expect(findLabel(result.items, 'Show Constraints')).toBeUndefined()
  })

  it('shows Show Constraints when showConstraintTiles is false', () => {
    const result = buildContextMenu(
      defaultInput({ activeSketchFeatureId: 'sketch1', showConstraintTiles: false }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Show Constraints')!.disabled).toBeFalsy()
    expect(findLabel(result.items, 'Hide Constraints')).toBeUndefined()
  })

  it('calls onToggleConstraintTiles when Hide Constraints is clicked', () => {
    let called = false
    const callbacks = defaultCallbacks()
    callbacks.onToggleConstraintTiles = () => { called = true }
    const result = buildContextMenu(
      defaultInput({ activeSketchFeatureId: 'sketch1', showConstraintTiles: true }),
      callbacks,
    )
    findLabel(result.items, 'Hide Constraints')!.onClick()
    expect(called).toBe(true)
  })

  it('greys both freeze slots with no projected target and keeps them in place', () => {
    const result = buildContextMenu(
      defaultInput({ activeSketchFeatureId: 'sketch1', projectedTargetIds: [] }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Convert to fixed')!.disabled).toBe(true)
    expect(findLabel(result.items, 'Break link (keep free)')!.disabled).toBe(true)
  })

  it('offers Convert to fixed and Break link only for a projected target', () => {
    const callbacks = defaultCallbacks()
    const seen: Array<['fixed' | 'free', readonly string[]]> = []
    callbacks.onFreezeProjection = (mode, targets) => { seen.push([mode, targets]) }
    const result = buildContextMenu(
      defaultInput({
        activeSketchFeatureId: 'sketch1',
        projectedTargetIds: ['entity:sketch1:pe1'],
      }),
      callbacks,
    )
    const fixed = findLabel(result.items, 'Convert to fixed')!
    const free = findLabel(result.items, 'Break link (keep free)')!
    expect(fixed.disabled).toBeFalsy()
    expect(free.disabled).toBeFalsy()
    fixed.onClick()
    free.onClick()
    expect(seen).toEqual([
      ['fixed', ['entity:sketch1:pe1']],
      ['free', ['entity:sketch1:pe1']],
    ])
  })

  it('puts the cleanup after the freeze pair and the driven toggle, before Rebuild', () => {
    const result = buildContextMenu(
      defaultInput({ features: planeAndSketch, activeSketchFeatureId: 'sketch1' }),
      defaultCallbacks(),
    )
    const labels = result.items.map(i => i.label)
    expect(labels.indexOf(DANGLING)).toBe(labels.indexOf('Make dimension driven') + 1)
    expect(labels.indexOf('Rebuild')).toBe(labels.indexOf(DANGLING) + 1)
  })

  it('greys the cleanup when the open sketch has nothing flagged, even if another sketch does', () => {
    const seen: string[] = []
    const callbacks = defaultCallbacks()
    callbacks.onRemoveDanglingContent = id => { seen.push(id) }
    const result = buildContextMenu(
      defaultInput({
        features: planeAndSketch,
        activeSketchFeatureId: 'sketch1',
        hasDanglingContent: id => id === 'sketch2',
      }),
      callbacks,
    )
    const item = findLabel(result.items, DANGLING)!
    expect(item.disabled).toBe(true)
    item.onClick()
    expect(seen).toEqual([])
  })

  it('runs the cleanup for the open sketch only', () => {
    const seen: string[] = []
    const callbacks = defaultCallbacks()
    callbacks.onRemoveDanglingContent = id => { seen.push(id) }
    const result = buildContextMenu(
      defaultInput({
        features: planeAndSketch,
        activeSketchFeatureId: 'sketch1',
        hasDanglingContent: () => true,
      }),
      callbacks,
    )
    const item = findLabel(result.items, DANGLING)!
    expect(item.disabled).toBeFalsy()
    item.onClick()
    expect(seen).toEqual(['sketch1'])
  })

  it('drops the part-board management slots inside sketch edit but keeps Rename', () => {
    const result = buildContextMenu(
      defaultInput({ features: planeAndSketch, activeSketchFeatureId: 'sketch1' }),
      defaultCallbacks(),
    )
    for (const label of ['New Sketch', 'Suppress', 'Delete']) {
      expect(findLabel(result.items, label)).toBeUndefined()
    }
    expect(findLabel(result.items, 'Rename')).toBeTruthy()
  })
})

describe('parts row commands', () => {
  it('starts a prefilled Delete Part edit card from Delete', () => {
    const seen: string[] = []
    const callbacks = defaultCallbacks()
    callbacks.onDeletePart = id => { seen.push(id) }
    const result = buildContextMenu(
      defaultInput({ surface: 'parts', targetId: 'body:b1', partLabels: { b1: 'Part 1' } }),
      callbacks,
    )
    const del = findLabel(result.items, 'Delete')!
    expect(del.disabled).toBeFalsy()
    del.onClick()
    expect(seen).toEqual(['b1'])
  })

  it('keeps the prefilled Delete Part card when the resolved set is the clicked part alone', () => {
    const seen: string[] = []
    const callbacks = defaultCallbacks()
    callbacks.onDeletePart = id => { seen.push(`card:${id}`) }
    callbacks.onDeleteTargets = ids => { seen.push(`bulk:${ids.join(',')}`) }
    const result = buildContextMenu(
      defaultInput({
        surface: 'parts',
        targetId: 'body:b1',
        partLabels: { b1: 'Part 1' },
        deleteTargets: {
          ids: ['@b1'],
          plan: { featureIds: [], partIds: ['b1'], faceQueries: [] },
          removable: 1,
          noun: 'part',
        },
      }),
      callbacks,
    )
    const del = findLabel(result.items, 'Delete')!
    expect(del.disabled).toBeFalsy()
    del.onClick()
    expect(seen).toEqual(['card:b1'])
  })

  it('deletes a resolved set wider than the clicked part directly, as one command', () => {
    const seen: string[] = []
    const callbacks = defaultCallbacks()
    callbacks.onDeletePart = id => { seen.push(`card:${id}`) }
    callbacks.onDeleteTargets = ids => { seen.push(`bulk:${ids.join(',')}`) }
    const result = buildContextMenu(
      defaultInput({
        surface: 'parts',
        targetId: 'body:b1',
        partLabels: { b1: 'Part 1', b2: 'Part 2' },
        deleteTargets: {
          ids: ['@b1', '@b2'],
          plan: { featureIds: [], partIds: ['b1', 'b2'], faceQueries: [] },
          removable: 2,
          noun: 'part',
        },
      }),
      callbacks,
    )
    findLabel(result.items, 'Delete 2 parts')!.onClick()
    expect(seen).toEqual(['bulk:@b1,@b2'])
  })

  it('aims Color, Export and Rename at the part on a parts row', () => {
    const seen: string[] = []
    const callbacks = defaultCallbacks()
    callbacks.onSetPartColorPopover = opts => { if (opts) seen.push(`color:${opts.partId}`) }
    callbacks.onExportPart = id => { seen.push(`export:${id}`) }
    callbacks.onRequestRename = t => { seen.push(`rename:${t.id}`) }
    const result = buildContextMenu(
      defaultInput({ surface: 'parts', targetId: 'body:b1', partLabels: { b1: 'Part 1' }, pos: [3, 4] }),
      callbacks,
    )
    findLabel(result.items, 'Color')!.onClick()
    findLabel(result.items, 'Export')!.onClick()
    findLabel(result.items, 'Rename')!.onClick()
    expect(seen).toEqual(['color:b1', 'export:b1', 'rename:b1'])
  })
})

describe('board icons', () => {
  // Every slot carries its own picture: a shared icon made two commands look
  // like one, and a toggle showed the same eye in both of its states.
  function expectDistinctIcons(items: ContextMenuItem[]) {
    const icons = items.map(i => i.icon)
    expect(icons.every(Boolean)).toBe(true)
    expect(new Set(icons).size).toBe(icons.length)
  }

  const visibleSketch = [makeFeature({ id: 'sketch1', kind: 'sketch' })]
  const suppressedSketch = [makeFeature({ id: 'sketch1', kind: 'sketch', suppressed: true })]

  const partFixtures: Array<[string, BuildContextMenuInput]> = [
    ['visible feature', defaultInput({ targetId: 'sketch1', features: visibleSketch, visibleFeatures: new Set(['sketch1']) })],
    ['hidden feature', defaultInput({ targetId: 'sketch1', features: visibleSketch, visibleFeatures: new Set() })],
    ['visible suppressed feature', defaultInput({ targetId: 'sketch1', features: suppressedSketch, visibleFeatures: new Set(['sketch1']) })],
    ['hidden suppressed feature', defaultInput({ targetId: 'sketch1', features: suppressedSketch, visibleFeatures: new Set() })],
    ['visible body', defaultInput({ targetId: 'body:b1', partLabels: { b1: 'Body 1' } })],
    ['hidden body', defaultInput({ targetId: 'body:b1', partLabels: { b1: 'Body 1' }, visibleParts: new Set() })],
    ['parts row', defaultInput({ surface: 'parts', targetId: 'body:b1', partLabels: { b1: 'Body 1' } })],
    ['tree plane row', defaultInput({ surface: 'tree', targetId: 'plane1', features: [makeFeature({ id: 'plane1', kind: 'plane' })] })],
    ['empty viewport', defaultInput()],
  ]

  it.each(partFixtures)('gives every part-board slot its own icon: %s', (_state, fixture) => {
    expectDistinctIcons(buildContextMenu(fixture, defaultCallbacks()).items)
  })

  const sketchFixtures: Array<[string, BuildContextMenuInput]> = [
    ['visible sketch, tiles on', defaultInput({
      features: planeAndSketch,
      visibleFeatures: new Set(['sketch1']),
      activeSketchFeatureId: 'sketch1',
    })],
    ['hidden sketch, tiles on', defaultInput({
      features: planeAndSketch,
      visibleFeatures: new Set(),
      activeSketchFeatureId: 'sketch1',
    })],
    ['visible sketch, tiles off', defaultInput({
      features: planeAndSketch,
      visibleFeatures: new Set(['sketch1']),
      activeSketchFeatureId: 'sketch1',
      showConstraintTiles: false,
    })],
    ['hidden sketch, tiles off', defaultInput({
      features: planeAndSketch,
      visibleFeatures: new Set(),
      activeSketchFeatureId: 'sketch1',
      showConstraintTiles: false,
    })],
    ['projected pick', defaultInput({
      features: planeAndSketch,
      visibleFeatures: new Set(['sketch1']),
      activeSketchFeatureId: 'sketch1',
      projectedTargetIds: ['entity:sketch1:e1'],
    })],
    ['dangling content', defaultInput({
      features: planeAndSketch,
      visibleFeatures: new Set(['sketch1']),
      activeSketchFeatureId: 'sketch1',
      hasDanglingContent: () => true,
    })],
  ]

  it.each(sketchFixtures)('gives every sketch-board slot its own icon: %s', (_state, fixture) => {
    expectDistinctIcons(buildContextMenu(fixture, defaultCallbacks()).items)
  })

  it('changes the eye between Hide and Show', () => {
    const featureVisible = buildContextMenu(
      defaultInput({ targetId: 'sketch1', features: visibleSketch, visibleFeatures: new Set(['sketch1']) }),
      defaultCallbacks(),
    )
    const featureHidden = buildContextMenu(
      defaultInput({ targetId: 'sketch1', features: visibleSketch, visibleFeatures: new Set() }),
      defaultCallbacks(),
    )
    expect(findLabel(featureVisible.items, 'Hide')!.icon).not.toBe(findLabel(featureHidden.items, 'Show')!.icon)

    const partVisible = buildContextMenu(defaultInput({ targetId: 'body:b1' }), defaultCallbacks())
    const partHidden = buildContextMenu(
      defaultInput({ targetId: 'body:b1', visibleParts: new Set() }),
      defaultCallbacks(),
    )
    expect(findLabel(partVisible.items, 'Hide')!.icon).not.toBe(findLabel(partHidden.items, 'Show')!.icon)
  })

  it('changes the glyph between Suppress and Unsuppress', () => {
    const active = buildContextMenu(
      defaultInput({ targetId: 'sketch1', features: visibleSketch, visibleFeatures: new Set(['sketch1']) }),
      defaultCallbacks(),
    )
    const suppressed = buildContextMenu(
      defaultInput({ targetId: 'sketch1', features: suppressedSketch, visibleFeatures: new Set(['sketch1']) }),
      defaultCallbacks(),
    )
    expect(findLabel(active.items, 'Suppress')!.icon).not.toBe(findLabel(suppressed.items, 'Unsuppress')!.icon)
  })

  it('changes the tile between Show Constraints and Hide Constraints', () => {
    const shown = buildContextMenu(
      defaultInput({ activeSketchFeatureId: 'sketch1', showConstraintTiles: true }),
      defaultCallbacks(),
    )
    const hidden = buildContextMenu(
      defaultInput({ activeSketchFeatureId: 'sketch1', showConstraintTiles: false }),
      defaultCallbacks(),
    )
    expect(findLabel(shown.items, 'Hide Constraints')!.icon)
      .not.toBe(findLabel(hidden.items, 'Show Constraints')!.icon)
  })

  it('keeps a command on the same icon on every board', () => {
    const viewport = buildContextMenu(
      defaultInput({ targetId: 'sketch1', features: visibleSketch, visibleFeatures: new Set(['sketch1']) }),
      defaultCallbacks(),
    )
    const tree = buildContextMenu(
      defaultInput({ surface: 'tree', targetId: 'sketch1', features: visibleSketch, visibleFeatures: new Set(['sketch1']) }),
      defaultCallbacks(),
    )
    const sketch = buildContextMenu(
      defaultInput({
        targetId: 'sketch1',
        features: visibleSketch,
        visibleFeatures: new Set(['sketch1']),
        activeSketchFeatureId: 'sketch1',
      }),
      defaultCallbacks(),
    )
    for (const label of ['Rebuild', 'Normal to']) {
      const icon = findLabel(viewport.items, label)!.icon
      expect(findLabel(tree.items, label)!.icon).toBe(icon)
      expect(findLabel(sketch.items, label)!.icon).toBe(icon)
    }
  })
})

// Management verbs (Suppress, Delete) must not fight the open sketch session.
// Rename uses its own gate now, so this one is only about those two verbs.
describe('canManageFeature', () => {
  const builtIns = new Set(['Top'])

  it('refuses a built-in id', () => {
    expect(canManageFeature('Top', builtIns, undefined)).toBe(false)
  })

  it('refuses the sketch under edit', () => {
    expect(canManageFeature('sketch1', builtIns, 'sketch1')).toBe(false)
  })

  it('allows any other authored feature, including while a sketch is open', () => {
    expect(canManageFeature('ex1', builtIns, 'sketch1')).toBe(true)
    expect(canManageFeature('ex1', builtIns, undefined)).toBe(true)
  })

  it('refuses a menu with no feature target', () => {
    expect(canManageFeature(undefined, builtIns, undefined)).toBe(false)
  })
})

// Rename only needs an authored id: renaming the open sketch is allowed, unlike
// Suppress and Delete, so the card and every board share this looser gate.
describe('canRenameFeature', () => {
  const builtIns = new Set(['Top'])

  it('refuses a built-in id and a missing target', () => {
    expect(canRenameFeature('Top', builtIns)).toBe(false)
    expect(canRenameFeature(undefined, builtIns)).toBe(false)
  })

  it('allows any authored feature, including the open sketch', () => {
    expect(canRenameFeature('ex1', builtIns)).toBe(true)
    expect(canRenameFeature('sketch1', builtIns)).toBe(true)
  })
})

// The Convert row's view flip: a kind-specific item, so it appears on that row
// alone and reads the stored top-level `sheet_view`.
describe('the Convert row view item', () => {
  const convert = makeFeature({ id: 'sm1', kind: 'sheet_metal_start' })

  it('offers Show flat on a folded sheet and writes the flip', () => {
    const onSetSheetView = vi.fn()
    const result = buildContextMenu(
      defaultInput({ surface: 'tree', targetId: 'sm1', features: [convert] }),
      { ...defaultCallbacks(), onSetSheetView },
    )
    const item = findLabel(result.items, 'Show flat')
    expect(item).toBeDefined()
    item!.onClick()
    expect(onSetSheetView).toHaveBeenCalledWith('sm1', 'flat')
  })

  it('offers Show folded when the sheet is flat', () => {
    const onSetSheetView = vi.fn()
    const flat = makeFeature({ id: 'sm1', kind: 'sheet_metal_start', sheet_view: 'flat' })
    const result = buildContextMenu(
      defaultInput({ surface: 'tree', targetId: 'sm1', features: [flat] }),
      { ...defaultCallbacks(), onSetSheetView },
    )
    const item = findLabel(result.items, 'Show folded')
    expect(item).toBeDefined()
    item!.onClick()
    expect(onSetSheetView).toHaveBeenCalledWith('sm1', 'folded')
  })

  it('is absent from a non-sheet row and from the other boards', () => {
    const extrude = makeFeature({ id: 'ex1', kind: 'extrude' })
    const tree = buildContextMenu(
      defaultInput({ surface: 'tree', targetId: 'ex1', features: [extrude] }),
      { ...defaultCallbacks(), onSetSheetView: () => {} },
    )
    expect(findLabel(tree.items, 'Show flat')).toBeUndefined()
    const parts = buildContextMenu(
      defaultInput({ surface: 'parts', features: [convert] }),
      { ...defaultCallbacks(), onSetSheetView: () => {} },
    )
    expect(findLabel(parts.items, 'Show flat')).toBeUndefined()
  })
})

// Hide/Show is one command over resolved targets: the page decides which things
// the selection names (resolveVisibilityTargets), and this board only words the
// item, greys it when nothing is writable, and hands the whole set to one
// callback. A null target map is the direct caller's one-item fallback.
describe('the resolved visibility item', () => {
  it('names the count for several targets and stays bare for one', () => {
    const three = buildContextMenu(
      defaultInput({
        targetPartId: 'b1',
        partLabels: { b1: 'Part 1' },
        visibilityTargets: { parts: ['b1', 'b2', 'b3'], features: [], clickedVisible: true },
      }),
      defaultCallbacks(),
    )
    expect(findLabel(three.items, 'Hide 3 items')).toBeTruthy()

    const one = buildContextMenu(
      defaultInput({
        targetPartId: 'b1',
        partLabels: { b1: 'Part 1' },
        visibilityTargets: { parts: ['b1'], features: [], clickedVisible: true },
      }),
      defaultCallbacks(),
    )
    expect(findLabel(one.items, 'Hide')).toBeTruthy()
    expect(findLabel(one.items, 'Hide 1 items')).toBeUndefined()
  })

  it('counts parts and reference features together', () => {
    const result = buildContextMenu(
      defaultInput({
        targetPartId: 'b1',
        partLabels: { b1: 'Part 1' },
        visibilityTargets: { parts: ['b1'], features: ['sk1', 'pl1'], clickedVisible: false },
      }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Show 3 items')).toBeTruthy()
  })

  it('is disabled for an empty target list', () => {
    const result = buildContextMenu(
      defaultInput({ visibilityTargets: { parts: [], features: [], clickedVisible: true } }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Hide')!.disabled).toBe(true)
  })

  it('hands every target to one onSetVisibility call with the wanted state', () => {
    const onSetVisibility = vi.fn()
    const targets = { parts: ['b1', 'b2'], features: ['sk1'], clickedVisible: true }
    const result = buildContextMenu(
      defaultInput({ targetPartId: 'b1', partLabels: { b1: 'Part 1' }, visibilityTargets: targets }),
      { ...defaultCallbacks(), onSetVisibility },
    )
    findLabel(result.items, 'Hide 3 items')!.onClick()
    expect(onSetVisibility).toHaveBeenCalledTimes(1)
    expect(onSetVisibility).toHaveBeenCalledWith(targets, false)
  })
})

describe('the Show all parts item', () => {
  it('sits right after Hide/Show on the viewport and parts boards', () => {
    const viewport = buildContextMenu(defaultInput(), defaultCallbacks())
    expect(viewport.items.map(item => item.label)).toContain('Show all parts')
    expect(viewport.items.findIndex(item => item.label === 'Show all parts'))
      .toBe(viewport.items.findIndex(item => item.label === 'Show') + 1)

    const parts = buildContextMenu(
      defaultInput({ surface: 'parts', targetId: 'body:b1', partLabels: { b1: 'Part 1' } }),
      defaultCallbacks(),
    )
    expect(parts.items.findIndex(item => item.label === 'Show all parts'))
      .toBe(parts.items.findIndex(item => item.label === 'Hide') + 1)
  })

  it('is greyed with no hidden part and enabled once one is hidden', () => {
    const none = buildContextMenu(
      defaultInput({ orderedPartIds: ['b1', 'b2'], partLabels: { b1: 'Part 1', b2: 'Part 2' } }),
      defaultCallbacks(),
    )
    expect(findLabel(none.items, 'Show all parts')!.disabled).toBe(true)

    const one = buildContextMenu(
      defaultInput({
        orderedPartIds: ['b1', 'b2'],
        partLabels: { b1: 'Part 1', b2: 'Part 2' },
        visibleParts: new Set(['b1']),
      }),
      defaultCallbacks(),
    )
    expect(findLabel(one.items, 'Show all parts')!.disabled).toBeFalsy()
  })

  it('asks for exactly the hidden parts, visible, through the same callback', () => {
    const onSetVisibility = vi.fn()
    const result = buildContextMenu(
      defaultInput({
        orderedPartIds: ['b1', 'b2', 'b3'],
        partLabels: { b1: 'Part 1', b2: 'Part 2', b3: 'Part 3' },
        visibleParts: new Set(['b2']),
      }),
      { ...defaultCallbacks(), onSetVisibility },
    )
    findLabel(result.items, 'Show all parts')!.onClick()
    expect(onSetVisibility).toHaveBeenCalledTimes(1)
    expect(onSetVisibility).toHaveBeenCalledWith({ parts: ['b1', 'b3'], features: [], clickedVisible: false }, true)
  })
})

describe('the resolved bulk verbs', () => {
  it('names the suppression count and hands the explicit state to one call', () => {
    const onSetSuppression = vi.fn()
    const result = buildContextMenu(
      defaultInput({
        surface: 'tree',
        targetId: 'ex1',
        features: [makeFeature({ id: 'ex1', kind: 'extrude' }), makeFeature({ id: 'ex2', kind: 'extrude' })],
        suppressionTargets: { featureIds: ['ex1', 'ex2'], clickedSuppressed: false },
      }),
      { ...defaultCallbacks(), onSetSuppression },
    )
    const item = findLabel(result.items, 'Suppress 2 features')!
    expect(item.disabled).toBeFalsy()
    item.onClick()
    expect(onSetSuppression).toHaveBeenCalledWith(['ex1', 'ex2'], true)
  })

  it('greys the suppression slot without dropping it when every target skips', () => {
    const result = buildContextMenu(
      defaultInput({
        surface: 'tree',
        targetId: 'ex1',
        features: [makeFeature({ id: 'ex1', kind: 'extrude' })],
        suppressionTargets: { featureIds: [], clickedSuppressed: false },
      }),
      defaultCallbacks(),
    )
    const item = findLabel(result.items, 'Suppress')!
    expect(item.disabled).toBe(true)
    expect(result.items).toHaveLength(TREE_BOARD.length)
  })

  it('offers Unsuppress for a suppressed clicked row named with its count', () => {
    const onSetSuppression = vi.fn()
    const result = buildContextMenu(
      defaultInput({
        surface: 'tree',
        targetId: 'ex1',
        features: [makeFeature({ id: 'ex1', kind: 'extrude', suppressed: true })],
        suppressionTargets: { featureIds: ['ex1'], clickedSuppressed: true },
      }),
      { ...defaultCallbacks(), onSetSuppression },
    )
    findLabel(result.items, 'Unsuppress')!.onClick()
    expect(onSetSuppression).toHaveBeenCalledWith(['ex1'], false)
  })

  it('names the delete count and hands the resolved ids to the one handler', () => {
    const onDeleteTargets = vi.fn()
    const result = buildContextMenu(
      defaultInput({
        surface: 'tree',
        targetId: 'ex1',
        features: [makeFeature({ id: 'ex1', kind: 'extrude' })],
        deleteTargets: {
          ids: ['@ex1', '@ex2'],
          plan: { featureIds: ['ex1', 'ex2'], partIds: [], faceQueries: [] },
          removable: 2,
          noun: 'feature',
        },
      }),
      { ...defaultCallbacks(), onDeleteTargets },
    )
    const item = findLabel(result.items, 'Delete 2 features')!
    expect(item.disabled).toBeFalsy()
    item.onClick()
    expect(onDeleteTargets).toHaveBeenCalledWith(['@ex1', '@ex2'])
  })

  it('greys Delete when nothing in the target set is removable', () => {
    const result = buildContextMenu(
      defaultInput({
        surface: 'tree',
        targetId: 'Origin',
        features: [makeFeature({ id: 'Origin', kind: 'origin' })],
        deleteTargets: {
          ids: ['@builtin_origin'],
          plan: { featureIds: [], partIds: [], faceQueries: [] },
          removable: 0,
          noun: null,
        },
      }),
      defaultCallbacks(),
    )
    expect(findLabel(result.items, 'Delete')!.disabled).toBe(true)
  })

  it('opens one color popover over every resolved part', () => {
    const onSetPartColorPopover = vi.fn()
    const result = buildContextMenu(
      defaultInput({
        surface: 'parts',
        targetId: 'body:b1',
        partLabels: { b1: 'Part 1', b2: 'Part 2' },
        colorTargets: ['b1', 'b2'],
        pos: [7, 8],
      }),
      { ...defaultCallbacks(), onSetPartColorPopover },
    )
    findLabel(result.items, 'Color 2 parts')!.onClick()
    expect(onSetPartColorPopover).toHaveBeenCalledWith({
      partId: 'b1',
      partIds: ['b1', 'b2'],
      position: [7, 8],
    })
  })

  it('greys Color when the target set names no part', () => {
    const result = buildContextMenu(
      defaultInput({
        surface: 'tree',
        targetId: 'sketch1',
        features: [makeFeature({ id: 'sketch1', kind: 'sketch' })],
        colorTargets: [],
      }),
      defaultCallbacks(),
    )
    // The tree board carries no Color slot at all; the parts board greys it.
    expect(findLabel(result.items, 'Color')).toBeUndefined()
    const parts = buildContextMenu(
      defaultInput({ surface: 'parts', targetId: 'body:b1', partLabels: { b1: 'Part 1' }, colorTargets: [] }),
      defaultCallbacks(),
    )
    expect(findLabel(parts.items, 'Color')!.disabled).toBe(true)
  })
})
