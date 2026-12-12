import { describe, it, expect } from 'vitest'
import {
  IdPipeline,
  SKETCH_SURFACE_LAYER_NAME, SKETCH_ENTITY_LAYER_NAME, DIMENSION_LABEL_LAYER_NAME,
} from '../IdPipeline'
import { FACE_LAYER_NAME, EDGE_LAYER_NAME, PLANE_LAYER_NAME } from '../layerNames'
import { effectiveAllowedLayers } from '@/registry/toolPickConfig'
import { PART_EDITOR_CONSUMED_LAYERS } from '@/components/Viewport/idDispatch/useIdBufferPointerDispatch'
import { IdImage } from './pickCanvasHarness'

/**
 * Why the project tool withdraws the edited sketch's own ids at registration.
 *
 * This is a headless characterisation of the collision space, not a GL test.
 * One pixel is the unit: the sketch layer is painted over the B-rep on that
 * pixel, in the order `IdPipeline` draws them, then decoded through the same
 * resolver and project filter the pointer dispatcher uses. An excluded layer
 * still erases an allowed one underneath, so a sketch area, curve or label
 * registered while project is armed would turn the body pixel into a dead
 * click. Withholding the ids at registration is what makes "anything but the
 * own sketch" the real target set.
 *
 * These tests pin that mechanism so a future refactor cannot re-register the
 * edited sketch's layers and quietly bring the dead click back; the component
 * tests prove the registration gate exists, these prove why it matters.
 */

const SIZE = 160
const MID = 80
const CURSOR = { x: MID + 0.5, y: MID + 0.5 }

function scene() {
  const image = new IdImage(SIZE, SIZE)
  const p = new IdPipeline({ width: SIZE, height: SIZE })
  p.target.markClean()
  return { image, p, renderer: image.renderer() }
}

function resolveUnderProject(
  p: IdPipeline,
  renderer: ReturnType<IdImage['renderer']>,
) {
  return p.resolveSync(renderer, CURSOR, {
    allowedLayers: effectiveAllowedLayers(PART_EDITOR_CONSUMED_LAYERS, 'project'),
  })
}

describe('project pick through the edited sketch', () => {
  it('turns a body face into a miss when the sketch area painted its pixel', () => {
    const { image, p, renderer } = scene()
    const face = p.registry.allocate(FACE_LAYER_NAME, 'face:F1')
    const area = p.registry.allocate(SKETCH_SURFACE_LAYER_NAME, 'area:S1:0')
    // The pipeline's order: the B-rep face at 0, then the sketch surface right
    // after it on the same face rung. This harness paints with an unconditional
    // overwrite and no depth model, while the real sketchSurface layer is
    // depth-test-against-prev: on a coplanar face whether it wins is the
    // unreliable case. What this pins is the resolve outcome, not a guaranteed
    // depth win: a pixel the excluded layer painted leaves nothing, so the
    // project filter answers a miss even though a body is right underneath.
    image.mark(MID, MID, face).mark(MID, MID, area)

    expect(resolveUnderProject(p, renderer)).toBeNull()
    // Without the filter the area itself answers, which is the pixel that was
    // actually overwritten.
    expect(p.resolveSync(renderer, CURSOR, { allowedLayers: PART_EDITOR_CONSUMED_LAYERS })?.entityKey)
      .toBe('area:S1:0')
    p.dispose()
  })

  it('answers the body face once the area was never registered', () => {
    const { image, p, renderer } = scene()
    const face = p.registry.allocate(FACE_LAYER_NAME, 'face:F1')
    image.mark(MID, MID, face)

    expect(resolveUnderProject(p, renderer)?.entityKey).toBe('face:F1')
    p.dispose()
  })

  it('lets an own sketch curve shadow a body edge, so the edge is unreachable', () => {
    const { image, p, renderer } = scene()
    const edge = p.registry.allocate(EDGE_LAYER_NAME, 'edge:E1')
    const line = p.registry.allocate(SKETCH_ENTITY_LAYER_NAME, 'entity:S1:L1')
    // The sketch entity layer clears depth and writes its pixel with
    // depthTest: false (depthWrite: false in IdPipeline), so its pixel replaces
    // the edge's.
    image.mark(MID, MID, edge).mark(MID, MID, line)

    // sketchEntity is allowed under project, but the tool refuses an id from
    // the active sketch (a sketch cannot project onto its own plane), so this
    // is a dead click rather than a projection. The edge it covered is gone.
    expect(resolveUnderProject(p, renderer)?.entityKey).toBe('entity:S1:L1')
    p.dispose()
  })

  it('answers the body edge once the own curve was never registered', () => {
    const { image, p, renderer } = scene()
    const edge = p.registry.allocate(EDGE_LAYER_NAME, 'edge:E1')
    image.mark(MID, MID, edge)

    expect(resolveUnderProject(p, renderer)?.entityKey).toBe('edge:E1')
    p.dispose()
  })

  it('loses a body face to a dimension label point while the label is in the buffer', () => {
    const { image, p, renderer } = scene()
    const face = p.registry.allocate(FACE_LAYER_NAME, 'face:F1')
    const label = p.registry.allocate(DIMENSION_LABEL_LAYER_NAME, 'dim:c1')
    image.mark(MID, MID, face).mark(MID, MID, label)

    expect(resolveUnderProject(p, renderer)).toBeNull()
    expect(p.resolveSync(renderer, CURSOR, { allowedLayers: PART_EDITOR_CONSUMED_LAYERS })?.entityKey)
      .toBe('dim:c1')
    p.dispose()
  })

  it('answers the body face once the label was never registered', () => {
    const { image, p, renderer } = scene()
    const face = p.registry.allocate(FACE_LAYER_NAME, 'face:F1')
    image.mark(MID, MID, face)

    expect(resolveUnderProject(p, renderer)?.entityKey).toBe('face:F1')
    p.dispose()
  })

  it('answers a document plane with a miss under project', () => {
    // Even where no body covers it, a plane is not a projection source: the
    // project filter drops the layer, so the pixel is a miss rather than a
    // plane hit (and a misleading plane hover).
    const { image, p, renderer } = scene()
    const plane = p.registry.allocate(PLANE_LAYER_NAME, '@builtin_plane_top')
    image.mark(MID, MID, plane)

    expect(resolveUnderProject(p, renderer)).toBeNull()
    expect(p.resolveSync(renderer, CURSOR, { allowedLayers: PART_EDITOR_CONSUMED_LAYERS })?.entityKey)
      .toBe('@builtin_plane_top')
    p.dispose()
  })
})
