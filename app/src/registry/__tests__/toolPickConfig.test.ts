import { describe, it, expect } from 'vitest'
import {
  getToolPickConfig, getToolAllowedLayers, effectiveAllowedLayers, sketchPickRegistrationEnabled,
  bandAllowedLayers, bandKeyAllowed, sketchEditOpen,
  TOOL_PICK_CONFIG, SKETCH_DRAW_EXCLUDED, PROJECT_EXCLUDED, DIMENSION_EXCLUDED,
} from '../toolPickConfig'
import {
  DIMENSION_LABEL_LAYER_NAME, FACE_LAYER_NAME, EDGE_LAYER_NAME, REFERENCE_EDGE_LAYER_NAME, VERTEX_LAYER_NAME,
  PLANE_LAYER_NAME, SKETCH_ENTITY_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME, ORIGIN_LAYER_NAME,
  SKETCH_SURFACE_LAYER_NAME, FEATURE_HANDLE_LAYER_NAME, PART_EDITOR_PICK_LAYER_NAMES,
} from '@/picking/layerNames'
import type { ActiveTool } from '@/types/cad'

describe('getToolAllowedLayers', () => {
  it('allows all layers under null (idle select) / drag / offset', () => {
    expect(getToolAllowedLayers(null)).toBeNull()
    expect(getToolAllowedLayers('drag')).toBeNull()
    expect(getToolAllowedLayers('offset')).toBeNull()
  })

  it('excludes dimensionLabel from drawing tools so clicks fall through to draw points', () => {
    const drawingTools = ['line', 'rect', 'center_rect', 'circle', 'arc', 'point', 'mirror'] as const
    for (const t of drawingTools) {
      const allowed = getToolAllowedLayers(t)
      expect(allowed).not.toBeNull()
      expect(allowed!.has(DIMENSION_LABEL_LAYER_NAME)).toBe(false)
    }
  })

  it('permits sketch / plane / origin and body edge/vertex picks under drawing tools, never a body face', () => {
    const allowed = getToolAllowedLayers('line')!
    expect(allowed.has(PLANE_LAYER_NAME)).toBe(true)
    expect(allowed.has(SKETCH_ENTITY_LAYER_NAME)).toBe(true)
    expect(allowed.has(SKETCH_VERTEX_LAYER_NAME)).toBe(true)
    expect(allowed.has(ORIGIN_LAYER_NAME)).toBe(true)
    // A body vertex or edge is a draw snap the commit projects; a body face is
    // never a snap, so a face under the cursor stays out mid-stroke.
    expect(allowed.has(FACE_LAYER_NAME)).toBe(false)
    expect(allowed.has(EDGE_LAYER_NAME)).toBe(true)
    expect(allowed.has(VERTEX_LAYER_NAME)).toBe(true)
  })

  it('drops only the document planes under the dimension tool so a click over one places the dimension', () => {
    const allowed = getToolAllowedLayers('dimension')!
    expect(allowed.has(PLANE_LAYER_NAME)).toBe(false)
    // Everything a dimension can target, or a label it can grab, stays pickable.
    for (const layer of [
      SKETCH_ENTITY_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME, ORIGIN_LAYER_NAME,
      EDGE_LAYER_NAME, VERTEX_LAYER_NAME, DIMENSION_LABEL_LAYER_NAME,
    ]) expect(allowed.has(layer), layer).toBe(true)
  })

  it('adds B-rep layers under the project tool so 3D geometry can be projected', () => {
    const allowed = getToolAllowedLayers('project')!
    expect(allowed.has(FACE_LAYER_NAME)).toBe(true)
    expect(allowed.has(EDGE_LAYER_NAME)).toBe(true)
    expect(allowed.has(VERTEX_LAYER_NAME)).toBe(true)
    // A document plane is not a projection source, so it is a dead click and a
    // misleading hover under project.
    expect(allowed.has(PLANE_LAYER_NAME)).toBe(false)
    expect(allowed.has(SKETCH_ENTITY_LAYER_NAME)).toBe(true)
    expect(allowed.has(SKETCH_VERTEX_LAYER_NAME)).toBe(true)
    expect(allowed.has(ORIGIN_LAYER_NAME)).toBe(true)
  })
})

describe('part-editor pick-layer partition', () => {
  // L2: every filtered preset is the canonical pick-layer list minus an explicit
  // exclusion set, so a layer added to PART_EDITOR_PICK_LAYER_NAMES is pickable
  // under every tool until that tool deliberately excludes it.
  it('SKETCH_DRAW, PROJECT_PICK and DIMENSION_PICK partition the part-editor pick layers', () => {
    for (const [tool, excluded] of [
      ['line', SKETCH_DRAW_EXCLUDED],
      ['project', PROJECT_EXCLUDED],
      ['dimension', DIMENSION_EXCLUDED],
    ] as const) {
      const allowed = getToolAllowedLayers(tool)!
      const drop = new Set<string>(excluded)
      for (const name of PART_EDITOR_PICK_LAYER_NAMES) {
        expect(allowed.has(name), `${tool}:${name}`).toBe(!drop.has(name))
      }
      for (const name of allowed) expect(PART_EDITOR_PICK_LAYER_NAMES).toContain(name)
    }
  })

  // A hard pin of today's membership so a future edit to an exclusion list is a
  // visible diff, not a silent behaviour change.
  it('pins the exact allowed membership per filtered tool', () => {
    expect([...getToolAllowedLayers('line')!].sort()).toEqual(
      [
        PLANE_LAYER_NAME, SKETCH_ENTITY_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME, ORIGIN_LAYER_NAME,
        EDGE_LAYER_NAME, VERTEX_LAYER_NAME,
      ].sort(),
    )
    expect([...getToolAllowedLayers('project')!].sort()).toEqual(
      [
        FACE_LAYER_NAME, EDGE_LAYER_NAME, REFERENCE_EDGE_LAYER_NAME, VERTEX_LAYER_NAME,
        SKETCH_ENTITY_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME, ORIGIN_LAYER_NAME,
      ].sort(),
    )
  })

  it('excludes sketchSurface and featureHandle from both filtered presets', () => {
    for (const tool of ['line', 'project'] as const) {
      expect(getToolAllowedLayers(tool)!.has(SKETCH_SURFACE_LAYER_NAME)).toBe(false)
      expect(getToolAllowedLayers(tool)!.has(FEATURE_HANDLE_LAYER_NAME)).toBe(false)
    }
  })
})

describe('effectiveAllowedLayers', () => {
  // L3: the single place `consumed ∩ toolAllowed` is composed.
  it('intersects the consumed set with the tool filter', () => {
    const consumed = new Set([FACE_LAYER_NAME, PLANE_LAYER_NAME])
    // null filter -> consumed returned by identity
    expect(effectiveAllowedLayers(consumed, null)).toBe(consumed)
    expect(effectiveAllowedLayers(consumed, 'drag')).toBe(consumed)
    // drawing tool -> body faces filtered out, the plane and body edge survive
    expect([...effectiveAllowedLayers(consumed, 'line')]).toEqual([PLANE_LAYER_NAME])
    expect([...effectiveAllowedLayers(new Set([FACE_LAYER_NAME, EDGE_LAYER_NAME]), 'line')])
      .toEqual([EDGE_LAYER_NAME])
    // project keeps B-rep
    expect(effectiveAllowedLayers(consumed, 'project').has(FACE_LAYER_NAME)).toBe(true)
  })
})

describe('bandAllowedLayers', () => {
  const consumed = new Set(PART_EDITOR_PICK_LAYER_NAMES)

  it('collects only sketch entities and vertices while a sketch edit is open', () => {
    const editing = bandAllowedLayers(consumed, null, true)
    expect([...editing].sort()).toEqual(
      [SKETCH_ENTITY_LAYER_NAME, SKETCH_VERTEX_LAYER_NAME].sort(),
    )
  })

  it('keeps the consumed and tool filters on top of the sketch-only rule', () => {
    // No preset excludes sketch entity or vertex layers today, so the consumed
    // set is the filter that can drop one; a tool filter would intersect the
    // same way. Every preset still intersects down to the same sketch-only pair.
    const withoutVertices = new Set(
      [...consumed].filter(layer => layer !== SKETCH_VERTEX_LAYER_NAME),
    )
    expect([...bandAllowedLayers(withoutVertices, 'line', true)]).toEqual([SKETCH_ENTITY_LAYER_NAME])
    expect(bandAllowedLayers(consumed, 'line', true)).toEqual(bandAllowedLayers(consumed, 'drag', true))
  })

  it('leaves effectiveAllowedLayers unchanged outside a sketch edit', () => {
    expect(bandAllowedLayers(consumed, null, false)).toEqual(effectiveAllowedLayers(consumed, null))
    expect(bandAllowedLayers(consumed, 'line', false)).toEqual(effectiveAllowedLayers(consumed, 'line'))
    expect(bandAllowedLayers(consumed, 'drag', false).has(FACE_LAYER_NAME)).toBe(true)
  })

  it('excludes the sketch surface, origin marker and body layers while editing', () => {
    const editing = bandAllowedLayers(consumed, null, true)
    for (const layer of [
      SKETCH_SURFACE_LAYER_NAME, ORIGIN_LAYER_NAME, FACE_LAYER_NAME, EDGE_LAYER_NAME,
      VERTEX_LAYER_NAME, PLANE_LAYER_NAME,
    ]) expect(editing.has(layer), layer).toBe(false)
  })
})

describe('bandKeyAllowed', () => {
  it('keeps the active sketch keys and drops another visible sketch', () => {
    expect(bandKeyAllowed('entity:sk1:l1', 'sk1')).toBe(true)
    expect(bandKeyAllowed('entity:sk2:l1', 'sk1')).toBe(false)
    expect(bandKeyAllowed('vertex:sk1:l1:start', 'sk1')).toBe(true)
    expect(bandKeyAllowed('vertex:sk2:l1:start', 'sk1')).toBe(false)
    // Projected entities are stored under the active sketch's own id.
    expect(bandKeyAllowed('entity:sk1:proj:1', 'sk1')).toBe(true)
  })

  it('allows every key when no sketch edit is open', () => {
    expect(bandKeyAllowed('entity:sk2:l1', null)).toBe(true)
    expect(bandKeyAllowed('@feat1/face/0', null)).toBe(true)
  })
})

describe('sketchEditOpen', () => {
  it('is true only for a non-empty active sketch id', () => {
    expect(sketchEditOpen('sk1')).toBe(true)
    expect(sketchEditOpen(null)).toBe(false)
    expect(sketchEditOpen(undefined)).toBe(false)
    expect(sketchEditOpen('')).toBe(false)
  })
})

describe('getToolPickConfig.clearsSelectionOnEnter', () => {
  it('is true only for the dimension tool', () => {
    expect(getToolPickConfig('dimension').clearsSelectionOnEnter).toBe(true)
    expect(getToolPickConfig('line').clearsSelectionOnEnter).toBe(false)
    expect(getToolPickConfig('project').clearsSelectionOnEnter).toBe(false)
    expect(getToolPickConfig('drag').clearsSelectionOnEnter).toBe(false)
    expect(getToolPickConfig(null).clearsSelectionOnEnter).toBe(false)
  })
})

describe('getToolPickConfig.staysArmedAfterCommit', () => {
  it('is true for every SKETCH_DRAW tool', () => {
    const drawTools = ['line', 'rect', 'center_rect', 'circle', 'arc', 'ellipse',
      'spline', 'point', 'ngon', 'mirror'] as const
    for (const t of drawTools) {
      expect(getToolPickConfig(t).staysArmedAfterCommit, t).toBe(true)
    }
  })

  it('is true for dimension and project', () => {
    expect(getToolPickConfig('dimension').staysArmedAfterCommit).toBe(true)
    expect(getToolPickConfig('project').staysArmedAfterCommit).toBe(true)
  })

  it('is false for drag, offset and idle select (null)', () => {
    expect(getToolPickConfig('drag').staysArmedAfterCommit).toBe(false)
    expect(getToolPickConfig('offset').staysArmedAfterCommit).toBe(false)
    expect(getToolPickConfig(null).staysArmedAfterCommit).toBe(false)
  })
})

describe('getToolPickConfig.picksInactiveSketches', () => {
  // The field exists so every tool has to state the policy: the table iterated
  // here is the exhaustive Record, so a newly added tool is covered by these
  // pins without anyone remembering to extend a list.
  it('is declared by every tool and by idle select', () => {
    for (const tool of Object.keys(TOOL_PICK_CONFIG)) {
      expect(typeof getToolPickConfig(tool as NonNullable<ActiveTool>).picksInactiveSketches, tool).toBe('boolean')
    }
    expect(getToolPickConfig(null).picksInactiveSketches).toBe(false)
  })

  it('is true only for the project tool', () => {
    for (const [tool, config] of Object.entries(TOOL_PICK_CONFIG)) {
      expect(config.picksInactiveSketches, tool).toBe(tool === 'project')
    }
  })
})

describe('getToolPickConfig.picksEditedSketch', () => {
  // Same forcing function as picksInactiveSketches: the table iterated here is
  // the exhaustive Record, so a new tool cannot skip the pin.
  it('is declared by every tool and by idle select', () => {
    for (const tool of Object.keys(TOOL_PICK_CONFIG)) {
      expect(typeof getToolPickConfig(tool as NonNullable<ActiveTool>).picksEditedSketch, tool).toBe('boolean')
    }
    expect(typeof getToolPickConfig(null).picksEditedSketch).toBe('boolean')
  })

  it('is true for every tool except project', () => {
    for (const [tool, config] of Object.entries(TOOL_PICK_CONFIG)) {
      expect(config.picksEditedSketch, tool).toBe(tool !== 'project')
    }
    expect(getToolPickConfig(null).picksEditedSketch).toBe(true)
  })
})

describe('sketchPickRegistrationEnabled', () => {
  const facts = {
    activeFeatureId: 'B',
    isEditing: false,
    activeTool: 'project' as ActiveTool,
    visible: true,
    suppressed: false,
  }

  it('registers the edited sketch under every tool but project', () => {
    expect(sketchPickRegistrationEnabled({ ...facts, isEditing: true, activeTool: null })).toBe(true)
    expect(sketchPickRegistrationEnabled({ ...facts, isEditing: true, activeTool: 'project' })).toBe(false)
    for (const tool of ['line', 'dimension', 'split', 'trim', 'extend'] as const) {
      expect(sketchPickRegistrationEnabled({ ...facts, isEditing: true, activeTool: tool }), tool).toBe(true)
    }
  })

  it('registers every sketch when no sketch is being edited', () => {
    expect(sketchPickRegistrationEnabled({ ...facts, activeFeatureId: null })).toBe(true)
    expect(sketchPickRegistrationEnabled({ ...facts, activeFeatureId: undefined, activeTool: null })).toBe(true)
  })

  it('registers an inactive visible sketch only while the project tool is armed', () => {
    expect(sketchPickRegistrationEnabled(facts)).toBe(true)
    expect(sketchPickRegistrationEnabled({ ...facts, activeTool: null })).toBe(false)
    expect(sketchPickRegistrationEnabled({ ...facts, activeTool: 'line' })).toBe(false)
    expect(sketchPickRegistrationEnabled({ ...facts, activeTool: 'dimension' })).toBe(false)
  })

  it('keeps a hidden or suppressed sketch out under every tool', () => {
    expect(sketchPickRegistrationEnabled({ ...facts, visible: false })).toBe(false)
    expect(sketchPickRegistrationEnabled({ ...facts, suppressed: true })).toBe(false)
    // Even the edited sketch: there is no drawn geometry to pick.
    expect(sketchPickRegistrationEnabled({ ...facts, isEditing: true, visible: false })).toBe(false)
    expect(sketchPickRegistrationEnabled({ ...facts, activeFeatureId: null, suppressed: true })).toBe(false)
  })
})
