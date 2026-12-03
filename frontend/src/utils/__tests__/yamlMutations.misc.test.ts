import { describe, it, expect, afterEach, vi } from 'vitest'
import type { PartDoc } from '@/types/cad'
import { applyMoveEntity, applySetConstraintValue, applyAddEntity, applyAddProjectedEntity } from '@/utils/yamlMutations/sketch'
import { applyPortedMutation } from '@/session/partMutationBridge'
import { applyReorderPickField } from '@/utils/yamlMutations/featureAdmin'
import { applyAddFillet, applyAddChamfer, applySetFilletField, applySetChamferField } from '@/utils/yamlMutations/featureDefs'
import { applyAddBoolean, applySetBooleanField } from '@/utils/yamlMutations/featureDefs'
import { applySetLinearPatternField } from '@/utils/yamlMutations/featureDefs'
import { randomId, warn, refMatchesEntity, setIdScope, setIdSource } from '@/utils/yamlMutations/helpers'
import { featureAt } from '@/testing/featureAccess'

// The part_style family is Rust now; these aliases keep the reducer tests
// reading like the applier calls they replaced while exercising the ported path.
const applyRenamePart = (doc: PartDoc, partId: string, name: string) =>
  applyPortedMutation(doc, { type: 'rename_part', bodyId: partId, name })
const applySetPartColor = (doc: PartDoc, partId: string, color: string) =>
  applyPortedMutation(doc, { type: 'set_part_color', bodyId: partId, color })
const applySetPartTransparency = (doc: PartDoc, partId: string, transparency: number) =>
  applyPortedMutation(doc, { type: 'set_part_transparency', bodyId: partId, transparency })
const applySetPartMetalness = (doc: PartDoc, partId: string, metalness: number) =>
  applyPortedMutation(doc, { type: 'set_part_metalness', bodyId: partId, metalness })
const applySetPartRoughness = (doc: PartDoc, partId: string, roughness: number) =>
  applyPortedMutation(doc, { type: 'set_part_roughness', bodyId: partId, roughness })
const applySetPartTransmission = (doc: PartDoc, partId: string, transmission: number) =>
  applyPortedMutation(doc, { type: 'set_part_transmission', bodyId: partId, transmission })

const pattern0 = (doc: PartDoc) => featureAt(doc, 0, 'linear_pattern').linear_pattern
const boolean0 = (doc: PartDoc) => featureAt(doc, 0, 'boolean').boolean
const chamfer0 = (doc: PartDoc) => featureAt(doc, 0, 'chamfer').chamfer
const constraints0 = (doc: PartDoc) => featureAt(doc, 0, 'sketch').constraints!
const delete_part0 = (doc: PartDoc) => featureAt(doc, 0, 'delete_body').delete_body
const entities0 = (doc: PartDoc) => featureAt(doc, 0, 'sketch').entities!
const extrude0 = (doc: PartDoc) => featureAt(doc, 0, 'extrude').extrude
const fillet0 = (doc: PartDoc) => featureAt(doc, 0, 'fillet').fillet
const initial0 = (doc: PartDoc) => featureAt(doc, 0, 'sketch').initial!
const revolve0 = (doc: PartDoc) => featureAt(doc, 0, 'revolve').revolve
const sweep0 = (doc: PartDoc) => featureAt(doc, 0, 'sweep').sweep
const transform0 = (doc: PartDoc) => featureAt(doc, 0, 'transform').transform

function makeSketchDoc(): PartDoc {
  return {
    version: 1,
    kind: 'part',
    features: [
      {
        id: 'Sketch1',
        kind: 'sketch',
        entities: [
          { id: 'line1', kind: 'line' },
          { id: 'circ1', kind: 'circle' },
        ],
        initial: {
          line1: [0, 0, 10, 0],
          circ1: [5, 5, 3],
        },
        constraints: [
          { id: 'c_horiz', kind: 'horizontal', target: '$line1' },
          { id: 'c_len', kind: 'length', target: '$line1', value: 10 },
        ],
      },
    ],
  }
}

describe('applyMoveEntity', () => {
  it('moves entity by delta', () => {
    const doc = makeSketchDoc()
    applyMoveEntity(doc, 'Sketch1', 'line1', [2, 3])
    expect(initial0(doc).line1).toEqual([2, 3, 12, 3])
  })

  it('no-ops when delta is zero', () => {
    const doc = makeSketchDoc()
    applyMoveEntity(doc, 'Sketch1', 'line1', [0, 0])
    expect(initial0(doc).line1).toEqual([0, 0, 10, 0])
  })

  it('no-ops for unknown entity', () => {
    const doc = makeSketchDoc()
    applyMoveEntity(doc, 'Sketch1', 'nonexistent', [5, 5])
    expect(initial0(doc).line1).toEqual([0, 0, 10, 0])
  })

  it('moves circle by delta', () => {
    const doc = makeSketchDoc()
    applyMoveEntity(doc, 'Sketch1', 'circ1', [-1, 2])
    expect(initial0(doc).circ1).toEqual([4, 7, 3])
  })
})

describe('applySetConstraintValue', () => {
  it('sets constraint value rounded to the document grid', () => {
    const doc = makeSketchDoc()
    applySetConstraintValue(doc, 'Sketch1', 'c_len', 42.567891234)
    expect(constraints0(doc).find(c => c.id === 'c_len')!.value).toBe(42.567891)
  })

  it('no-ops for unknown constraint id', () => {
    const doc = makeSketchDoc()
    applySetConstraintValue(doc, 'Sketch1', 'nonexistent', 99)
    expect(constraints0(doc).find(c => c.id === 'c_len')!.value).toBe(10)
  })

  it('no-ops for unknown feature', () => {
    const doc = makeSketchDoc()
    applySetConstraintValue(doc, 'NoSuchFeature', 'c_len', 99)
    expect(constraints0(doc).find(c => c.id === 'c_len')!.value).toBe(10)
  })

  // round(NaN) is NaN: a non-finite value must be rejected, not persisted.
  it('ignores a non-finite value instead of persisting NaN', () => {
    const doc = makeSketchDoc()
    applySetConstraintValue(doc, 'Sketch1', 'c_len', NaN)
    expect(constraints0(doc).find(c => c.id === 'c_len')!.value).toBe(10)
  })
})

describe('applyAddEntity', () => {
  it('adds an entity with computed id', () => {
    const doc = makeSketchDoc()
    applyAddEntity(doc, 'Sketch1', 'circle', [10, 10, 5])
    expect(entities0(doc)).toHaveLength(3)
    const added = entities0(doc)[2]
    expect(added.kind).toBe('circle')
    expect(initial0(doc)[added.id]).toEqual([10, 10, 5])
  })

  it('adds an entity with specified id', () => {
    const doc = makeSketchDoc()
    applyAddEntity(doc, 'Sketch1', 'line', [0, 0, 5, 5], 'customId')
    expect(entities0(doc)).toHaveLength(3)
    const added = entities0(doc)[2]
    expect(added.id).toBe('customId')
    expect(added.kind).toBe('line')
  })

  it('no-ops for unknown feature', () => {
    const doc = makeSketchDoc()
    applyAddEntity(doc, 'NoSuchFeature', 'circle', [0, 0, 5])
    expect(entities0(doc)).toHaveLength(2)
  })

  it('initializes entities and initial arrays if missing', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'Sketch1', kind: 'sketch' }] }
    applyAddEntity(doc, 'Sketch1', 'line', [0, 0, 10, 0])
    expect(entities0(doc)).toHaveLength(1)
    expect(initial0(doc)).toBeDefined()
  })

  it('rounds coordinates to 6 decimal places', () => {
    const doc = makeSketchDoc()
    applyAddEntity(doc, 'Sketch1', 'line', [1.23456789, 9.87654321, 0, 0])
    const added = entities0(doc)[2]
    expect(initial0(doc)[added.id]).toEqual([1.234568, 9.876543, 0, 0])
  })
})

describe('applyAddProjectedEntity', () => {
  it('adds a projected entity with a projection constraint', () => {
    const doc = makeSketchDoc()
    applyAddProjectedEntity(doc, 'Sketch1', 'line', '@builtin_origin')
    expect(entities0(doc)).toHaveLength(3)
    const added = entities0(doc)[2]
    expect(added.kind).toBe('line')
    const constraints = (doc.features?.[0] as { constraints?: { kind: string; source?: string }[] })?.constraints ?? []
    expect(constraints.some(c => c.kind === 'projection' && c.source === '@builtin_origin')).toBe(true)
  })

  it('honours a caller-supplied entity id', () => {
    const doc = makeSketchDoc()
    applyAddProjectedEntity(doc, 'Sketch1', 'line', '@builtin_origin', 'proj1')
    expect(entities0(doc)[2].id).toBe('proj1')
  })

  it('no-ops for unknown feature', () => {
    const doc = makeSketchDoc()
    applyAddProjectedEntity(doc, 'NoSuchFeature', 'line', '@builtin_origin')
    expect(entities0(doc)).toHaveLength(2)
  })

  it('initializes entities array if missing', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'S1', kind: 'sketch' }] }
    applyAddProjectedEntity(doc, 'S1', 'circle', '@builtin_origin')
    expect(entities0(doc)).toHaveLength(1)
  })
})

describe('applyRenamePart', () => {
  it('sets part name in part_style', () => {
    const doc: PartDoc = { version: 1, kind: 'part' }
    applyRenamePart(doc, 'body_ex1', 'My Part')
    expect(doc.part_style!.body_ex1.name).toBe('My Part')
  })

  it('trims whitespace from name', () => {
    const doc: PartDoc = { version: 1, kind: 'part' }
    applyRenamePart(doc, 'body_ex1', '  Spaced Name  ')
    expect(doc.part_style!.body_ex1.name).toBe('Spaced Name')
  })

  it('no-ops on empty name', () => {
    const doc: PartDoc = { version: 1, kind: 'part' }
    applyRenamePart(doc, 'body_ex1', '   ')
    expect(doc.part_style).toBeUndefined()
  })

  it('initialises part_style if absent', () => {
    const doc: PartDoc = { version: 1, kind: 'part' }
    applyRenamePart(doc, 'body_ex1', 'Name')
    // The absent map is created holding exactly the renamed body.
    expect(doc.part_style).toEqual({ body_ex1: { name: 'Name' } })
  })

  it('accepts a hyphen, the audit pin for the non-variable rename', () => {
    const doc: PartDoc = { version: 1, kind: 'part' }
    applyRenamePart(doc, 'body_ex1', 'my-part')
    expect(doc.part_style!.body_ex1.name).toBe('my-part')
  })
})

describe('applySetPartColor', () => {
  it('sets part color', () => {
    const doc: PartDoc = { version: 1, kind: 'part' }
    applySetPartColor(doc, 'body_ex1', '#ff0000')
    expect(doc.part_style!.body_ex1.color).toBe('#ff0000')
  })

  it('trims whitespace', () => {
    const doc: PartDoc = { version: 1, kind: 'part' }
    applySetPartColor(doc, 'body_ex1', '  #00ff00  ')
    expect(doc.part_style!.body_ex1.color).toBe('#00ff00')
  })

  it('no-ops on empty color', () => {
    const doc: PartDoc = { version: 1, kind: 'part' }
    applySetPartColor(doc, 'body_ex1', '   ')
    expect(doc.part_style).toBeUndefined()
  })

  it('preserves existing part_style fields', () => {
    const doc: PartDoc = { version: 1, kind: 'part', part_style: { body_ex1: { name: 'My Part' } } }
    applySetPartColor(doc, 'body_ex1', '#0000ff')
    expect(doc.part_style!.body_ex1.name).toBe('My Part')
    expect(doc.part_style!.body_ex1.color).toBe('#0000ff')
  })
})

// The four clamped [0, 1] part-style fields differ only by field name, so the
// set / clamp-high / clamp-low / preserve shape is one table, not four blocks.
describe('applySetPart* clamped fields', () => {
  const fields = [
    ['transparency', applySetPartTransparency],
    ['roughness', applySetPartRoughness],
    ['transmission', applySetPartTransmission],
    ['metalness', applySetPartMetalness],
  ] as const

  it.each(fields)('%s sets a finite value', (field, setter) => {
    const doc: PartDoc = { version: 1, kind: 'part' }
    setter(doc, 'body_ex1', 0.5)
    expect(doc.part_style!.body_ex1[field]).toBe(0.5)
  })

  it.each(fields)('%s clamps values above 1', (field, setter) => {
    const doc: PartDoc = { version: 1, kind: 'part' }
    setter(doc, 'body_ex1', 5)
    expect(doc.part_style!.body_ex1[field]).toBe(1)
  })

  it.each(fields)('%s clamps values below 0', (field, setter) => {
    const doc: PartDoc = { version: 1, kind: 'part' }
    setter(doc, 'body_ex1', -1)
    expect(doc.part_style!.body_ex1[field]).toBe(0)
  })

  it.each(fields)('%s preserves existing part_style fields', (field, setter) => {
    const doc: PartDoc = { version: 1, kind: 'part', part_style: { body_ex1: { name: 'Part' } } }
    setter(doc, 'body_ex1', 0.5)
    expect(doc.part_style!.body_ex1.name).toBe('Part')
    expect(doc.part_style!.body_ex1[field]).toBe(0.5)
  })
})

describe('applyAddFillet', () => {
  it('adds a fillet feature with defaults', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [] }
    applyAddFillet(doc, 'fillet1')
    expect(doc.features).toHaveLength(1)
    expect(doc.features![0]).toMatchObject({ id: 'fillet1', kind: 'fillet', fillet: { edges: [], radius: 1 } })
  })

  it('uses label when provided', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [] }
    applyAddFillet(doc, 'fillet1', 'My Fillet')
    expect(doc.features![0].label).toBe('My Fillet')
  })

  it('initializes features array if absent', () => {
    const doc: PartDoc = { version: 1, kind: 'part' }
    applyAddFillet(doc, 'fillet1')
    expect(doc.features).toHaveLength(1)
  })
})

describe('applyAddChamfer', () => {
  it('adds a chamfer feature with defaults', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [] }
    applyAddChamfer(doc, 'chamfer1')
    expect(doc.features).toHaveLength(1)
    expect(doc.features![0]).toMatchObject({ id: 'chamfer1', kind: 'chamfer', chamfer: { edges: [], distance: 1, kind: 'distance', angle: 45 } })
  })

  it('uses label when provided', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [] }
    applyAddChamfer(doc, 'chamfer1', 'My Chamfer')
    expect(doc.features![0].label).toBe('My Chamfer')
  })

  it('stores a two_distance kind with its second leg and reverse', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [] }
    applyAddChamfer(doc, 'chamfer1', 'Two distances', [], 1, 'two_distance', 2, 45, true)
    expect(chamfer0(doc)).toMatchObject({ distance: 1, kind: 'two_distance', distance2: 2, reverse: true })
  })

  it('keeps a plain add free of the asymmetric keys', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [] }
    applyAddChamfer(doc, 'chamfer1')
    const chamfer = chamfer0(doc)
    expect('distance2' in chamfer).toBe(false)
    expect('reverse' in chamfer).toBe(false)
  })
})

describe('applySetFilletField', () => {
  it('sets fillet radius', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'fillet1', kind: 'fillet', fillet: { edges: [], radius: 1 } }] }
    applySetFilletField(doc, 'fillet1', 'radius', 5)
    expect(fillet0(doc).radius).toBe(5)
  })

  it('no-ops for feature without fillet', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'ext1', kind: 'extrude', extrude: { sketch: ['s1'], distance: 10, direction: 'normal' } }] }
    applySetFilletField(doc, 'ext1', 'radius', 5)
    expect(extrude0(doc).distance).toBe(10)
  })
})

describe('applySetChamferField', () => {
  it('sets chamfer distance', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'chamfer1', kind: 'chamfer', chamfer: { edges: [], distance: 1, kind: 'distance', angle: 45 } }] }
    applySetChamferField(doc, 'chamfer1', 'distance', 3)
    expect(chamfer0(doc).distance).toBe(3)
  })

  it('no-ops for feature without chamfer', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [] }
    applySetChamferField(doc, 'nonexistent', 'distance', 3)
    expect(doc.features).toHaveLength(0)
  })
})

describe('applySetChamferField angle', () => {
  it('sets chamfer angle', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'chamfer1', kind: 'chamfer', chamfer: { edges: [], distance: 1, kind: 'distance', angle: 45 } }] }
    applySetChamferField(doc, 'chamfer1', 'angle', 60)
    expect(chamfer0(doc).angle).toBe(60)
  })
})

describe('applySetChamferField kind', () => {
  it('sets chamfer kind to angle_distance', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'chamfer1', kind: 'chamfer', chamfer: { edges: [], distance: 1, kind: 'distance', angle: 45 } }] }
    applySetChamferField(doc, 'chamfer1', 'kind', 'angle_distance')
    expect(chamfer0(doc).kind).toBe('angle_distance')
  })

  it('sets chamfer kind to two_distance', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'chamfer1', kind: 'chamfer', chamfer: { edges: [], distance: 1, kind: 'distance' } }] }
    applySetChamferField(doc, 'chamfer1', 'kind', 'two_distance')
    expect(chamfer0(doc).kind).toBe('two_distance')
  })

  it('sets chamfer kind to two_distance and seeds the second leg it shows', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'chamfer1', kind: 'chamfer', chamfer: { edges: [], distance: 3, kind: 'distance' } }] }
    applySetChamferField(doc, 'chamfer1', 'kind', 'two_distance')
    expect(chamfer0(doc).kind).toBe('two_distance')
    expect(chamfer0(doc).distance2).toBe(3)
  })

  it('keeps an existing second leg when switching to two_distance', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'chamfer1', kind: 'chamfer', chamfer: { edges: [], distance: 1, distance2: 5, kind: 'distance' } }] }
    applySetChamferField(doc, 'chamfer1', 'kind', 'two_distance')
    expect(chamfer0(doc).distance2).toBe(5)
  })

  it('sets the second distance', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'chamfer1', kind: 'chamfer', chamfer: { edges: [], distance: 1, kind: 'two_distance' } }] }
    applySetChamferField(doc, 'chamfer1', 'distance2', 2.5)
    expect(chamfer0(doc).distance2).toBe(2.5)
  })

  it('sets reverse', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'chamfer1', kind: 'chamfer', chamfer: { edges: [], distance: 1, kind: 'angle_distance', angle: 45 } }] }
    applySetChamferField(doc, 'chamfer1', 'reverse', true)
    expect(chamfer0(doc).reverse).toBe(true)
  })
})

describe('applyAddBoolean', () => {
  it('adds a boolean feature with defaults', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [] }
    applyAddBoolean(doc, 'bool1')
    expect(doc.features).toHaveLength(1)
    expect(doc.features![0]).toMatchObject({ id: 'bool1', kind: 'boolean', boolean: { operation: 'union', target: '', tools: [] } })
  })

  it('uses label when provided', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [] }
    applyAddBoolean(doc, 'bool1', 'My Boolean')
    expect(doc.features![0].label).toBe('My Boolean')
  })

  it('initializes features array if absent', () => {
    const doc: PartDoc = { version: 1, kind: 'part' }
    applyAddBoolean(doc, 'bool1')
    expect(doc.features).toHaveLength(1)
  })
})

describe('applySetBooleanField operation', () => {
  it('sets boolean operation', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'bool1', kind: 'boolean', boolean: { operation: 'union', target: '', tools: [] } }] }
    applySetBooleanField(doc, 'bool1', 'operation', 'subtract')
    expect(boolean0(doc).operation).toBe('subtract')
  })

  it('no-ops for feature without boolean', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'ext1', kind: 'extrude', extrude: { sketch: ['s1'], distance: 10, direction: 'normal' } }] }
    applySetBooleanField(doc, 'ext1', 'operation', 'intersect')
    expect(extrude0(doc).distance).toBe(10)
  })
})

describe('applySetBooleanField target', () => {
  it('sets boolean target', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'bool1', kind: 'boolean', boolean: { operation: 'union', target: '', tools: [] } }] }
    applySetBooleanField(doc, 'bool1', 'target', '@body_ex1')
    expect(boolean0(doc).target).toBe('@body_ex1')
  })
})

describe('applySetBooleanField keep_tools', () => {
  it('sets boolean keep_tools', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'bool1', kind: 'boolean', boolean: { operation: 'union', target: '', tools: [] } }] }
    applySetBooleanField(doc, 'bool1', 'keep_tools', true)
    expect(boolean0(doc).keep_tools).toBe(true)
  })

  it('can set keep_tools to false', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'bool1', kind: 'boolean', boolean: { operation: 'union', target: '', tools: [] } }] }
    applySetBooleanField(doc, 'bool1', 'keep_tools', false)
    expect(boolean0(doc).keep_tools).toBe(false)
  })
})

describe('applySetLinearPatternField direction_query', () => {
  it('sets direction_query on a linear pattern', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'pt1', kind: 'linear_pattern', linear_pattern: { subject: 'body', count: 2, pitch: 20, direction: [1, 0, 0], operation: 'add' } }] }
    applySetLinearPatternField(doc, 'pt1', 'direction_query', '@body_ex1/edge/0')
    expect(pattern0(doc).direction_query).toBe('@body_ex1/edge/0')
  })

  it('no-ops for feature without a pattern sub-dict', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'ext1', kind: 'extrude', extrude: { sketch: ['s1'], distance: 10, direction: 'normal' } }] }
    applySetLinearPatternField(doc, 'ext1', 'direction_query', '@body_ex1/edge/0')
    expect(extrude0(doc).distance).toBe(10)
  })
})

describe('applySetLinearPatternField direction_2_query', () => {
  it('sets direction_2_query with the second direction on', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'pt1', kind: 'linear_pattern', linear_pattern: { subject: 'body', second_direction: true, count: 2, pitch: 20, count_2: 2, pitch_2: 20, direction: [1, 0, 0], direction_2: [0, 1, 0], operation: 'add' } }] }
    applySetLinearPatternField(doc, 'pt1', 'direction_2_query', '@body_ex1/edge/1')
    expect(pattern0(doc).direction_2_query).toBe('@body_ex1/edge/1')
  })
})

describe('applySetLinearPatternField direction', () => {
  it('sets direction on a linear pattern', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'pt1', kind: 'linear_pattern', linear_pattern: { subject: 'body', count: 2, pitch: 20, direction: [1, 0, 0], operation: 'add' } }] }
    applySetLinearPatternField(doc, 'pt1', 'direction', [0, 1, 0])
    expect(pattern0(doc).direction).toEqual([0, 1, 0])
  })
})

describe('applySetLinearPatternField direction_2', () => {
  it('sets direction_2 with the second direction on', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'pt1', kind: 'linear_pattern', linear_pattern: { subject: 'body', second_direction: true, count: 2, pitch: 20, count_2: 2, pitch_2: 20, direction: [1, 0, 0], direction_2: [0, 1, 0], operation: 'add' } }] }
    applySetLinearPatternField(doc, 'pt1', 'direction_2', [1, 0, 0])
    expect(pattern0(doc).direction_2).toEqual([1, 0, 0])
  })
})

describe('applyReorderPickField', () => {
  it('reorders fillet edges', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'fillet1', kind: 'fillet', fillet: { edges: ['e1', 'e2', 'e3'], radius: 1 } }] }
    applyReorderPickField(doc, 'fillet1', 'edges', 0, 2)
    expect(fillet0(doc).edges).toEqual(['e2', 'e3', 'e1'])
  })

  it('reorders chamfer edges', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'chamfer1', kind: 'chamfer', chamfer: { edges: ['e1', 'e2'], distance: 1, kind: 'distance', angle: 45 } }] }
    applyReorderPickField(doc, 'chamfer1', 'edges', 1, 0)
    expect(chamfer0(doc).edges).toEqual(['e2', 'e1'])
  })

  it('reorders boolean tools', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'bool1', kind: 'boolean', boolean: { operation: 'union', target: '', tools: ['@body_a', '@body_b', '@body_c'] } }] }
    applyReorderPickField(doc, 'bool1', 'tools', 2, 0)
    expect(boolean0(doc).tools).toEqual(['@body_c', '@body_a', '@body_b'])
  })

  it('reorders delete_body bodies', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'db1', kind: 'delete_body', delete_body: { bodies: ['@body_a', '@body_b', '@body_c'] } }] }
    applyReorderPickField(doc, 'db1', 'bodies', 2, 0)
    expect(delete_part0(doc).bodies).toEqual(['@body_c', '@body_a', '@body_b'])
  })

  it('reorders transform bodies', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'tr1', kind: 'transform', transform: { bodies: ['@body_a', '@body_b'], operation: 'new', translation: [0, 0, 0], rotation_angle: 0, scale: 1 } }] }
    applyReorderPickField(doc, 'tr1', 'bodies', 1, 0)
    expect(transform0(doc).bodies).toEqual(['@body_b', '@body_a'])
  })

  it('reorders extrude sketch', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'ext1', kind: 'extrude', extrude: { sketch: ['s1', 's2', 's3'], distance: 10, direction: 'normal' } }] }
    applyReorderPickField(doc, 'ext1', 'sketch', 0, 2)
    expect(extrude0(doc).sketch).toEqual(['s2', 's3', 's1'])
  })

  it('reorders revolve sketch', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'rev1', kind: 'revolve', revolve: { sketch: ['s1', 's2'], angle: 90, axis: '@axis' } }] }
    applyReorderPickField(doc, 'rev1', 'sketch', 1, 0)
    expect(revolve0(doc).sketch).toEqual(['s2', 's1'])
  })

  it('reorders sweep profile sketches', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'sw1', kind: 'sweep', sweep: { sketch: ['s1', 's2', 's3'], path: ['p1'] } }] }
    applyReorderPickField(doc, 'sw1', 'sketch', 0, 2)
    expect(sweep0(doc).sketch).toEqual(['s2', 's3', 's1'])
  })

  it('reorders sweep paths', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'sw2', kind: 'sweep', sweep: { sketch: ['s1'], path: ['p1', 'p2', 'p3'] } }] }
    applyReorderPickField(doc, 'sw2', 'path', 2, 0)
    expect(sweep0(doc).path).toEqual(['p3', 'p1', 'p2'])
  })

  it('leaves sweep picks untouched when the requested order already holds', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'sw5', kind: 'sweep', sweep: { sketch: ['s1', 's2'], path: ['p1'] } }] }
    applyReorderPickField(doc, 'sw5', 'sketch', 1, 1)
    applyReorderPickField(doc, 'sw5', 'path', 0, 0)
    expect(sweep0(doc).sketch).toEqual(['s1', 's2'])
    expect(sweep0(doc).path).toEqual(['p1'])
  })

  it('normalizes a bare-string extrude sketch onto the live document instead of a throwaway array', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'ext2', kind: 'extrude', extrude: { sketch: 's1', distance: 10, direction: 'normal' } }] }
    applyReorderPickField(doc, 'ext2', 'sketch', 0, 0)
    expect(extrude0(doc).sketch).toEqual(['s1'])
  })

  it('normalizes a bare-string revolve sketch onto the live document instead of a throwaway array', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'rev2', kind: 'revolve', revolve: { sketch: 's1', angle: 90, axis: '@axis' } }] }
    applyReorderPickField(doc, 'rev2', 'sketch', 0, 0)
    expect(revolve0(doc).sketch).toEqual(['s1'])
  })

  it('normalizes a bare-string sweep sketch onto the live document instead of a throwaway array', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'sw3', kind: 'sweep', sweep: { sketch: 's1', path: ['p1'] } }] }
    applyReorderPickField(doc, 'sw3', 'sketch', 0, 0)
    expect(sweep0(doc).sketch).toEqual(['s1'])
  })

  it('normalizes a bare-string sweep path onto the live document instead of a throwaway array', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'sw4', kind: 'sweep', sweep: { sketch: ['s1'], path: 'p1' } }] }
    applyReorderPickField(doc, 'sw4', 'path', 0, 0)
    expect(sweep0(doc).path).toEqual(['p1'])
  })

  it('no-ops for unknown feature id', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [] }
    const before = structuredClone(doc)
    applyReorderPickField(doc, 'nonexistent', 'edges', 0, 1)
    expect(doc).toEqual(before)
    expect(doc.features).toEqual([])
  })

  it('no-ops for unknown field', () => {
    const doc: PartDoc = { version: 1, kind: 'part', features: [{ id: 'f1', kind: 'fillet', fillet: { edges: ['e1'], radius: 1 } }] }
    applyReorderPickField(doc, 'f1', 'unknown_field', 0, 0)
    expect(fillet0(doc).edges).toEqual(['e1'])
  })
})

describe('randomId', () => {
  it('returns a string of expected length', () => {
    const id = randomId(18)
    expect(id).toHaveLength(24)  // base64url of 18 bytes: 18*4/3 = 24, no padding
  })

  it('returns unique ids', () => {
    const ids = new Set(Array.from({ length: 100 }, () => randomId(12)))
    expect(ids.size).toBe(100)
  })

  it('produces URL-safe base64 (no +, / or =)', () => {
    const id = randomId(18)
    expect(id).not.toContain('+')
    expect(id).not.toContain('/')
    expect(id).not.toContain('=')
  })

  it('returns different lengths for different byte counts', () => {
    const id12 = randomId(12)
    const id18 = randomId(18)
    expect(id12.length).toBeLessThan(id18.length)
  })

  it('reports an id-space exhaustion instead of silently returning a collision', () => {
    // A source stuck on one id can never satisfy the scope, so past the redraw
    // bound the collision is loud (failLoud throws under test) rather than
    // silently returned.
    const previous = setIdScope(new Set(['dup']))
    setIdSource(() => 'dup')
    try {
      expect(() => randomId(12)).toThrow(/still collides/)
    } finally {
      setIdSource(null)
      setIdScope(previous)
    }
  })
})

describe('refMatchesEntity', () => {
  it('does not let a shorter id claim a longer id with a vertex suffix', () => {
    const id = 'c1AAAAAAAAAAAAAA'
    expect(refMatchesEntity(`$${id}end`, id)).toBe(true)
    expect(refMatchesEntity(`$${id}end`, 'c1')).toBe(false)
  })
})

describe('warn', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('forwards every argument to console.warn in dev', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    warn('applySetArray: feature F1 has no array', { id: 'F1' })
    expect(warnSpy).toHaveBeenCalledWith('applySetArray: feature F1 has no array', { id: 'F1' })
  })

  // The production build strips the diagnostic entirely, so a re-import under
  // DEV=false has to yield a no-op rather than a console write.
  it('is a no-op when DEV is false', async () => {
    vi.stubEnv('DEV', false)
    vi.resetModules()
    const { warn: prodWarn } = await import('@/utils/yamlMutations/helpers')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    prodWarn('must stay quiet')

    expect(warnSpy).not.toHaveBeenCalled()
  })
})
