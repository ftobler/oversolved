import { describe, it, expect } from 'vitest'
import type { HelixFeature, SketchFeature, PartFeature } from '@/types/cad'
import { makeAncestryQuery } from '@/kernel/query'
import { FEATURE_VISIBILITY_BY_KIND } from '@/components/layout/featureVisibilityKinds'
import {
  docVisibleFeatureIds, hiddenSelectedBuiltinPlanes, ownsVisibilityOverlay, visibleFeatureIds,
} from '@/utils/featureVisibility'

// The query a click on a sketch region commits (topologyDecorate's surface
// query), so the rule is exercised on the shape real picks store.
const area = (sk: string) => makeAncestryQuery([`@${sk}/c1`, 'surface:0', `@${sk}`], 'flatface')

const sketch = (id: string, extra: Partial<SketchFeature> = {}): SketchFeature => ({ id, kind: 'sketch', ...extra })
const helix = (id: string, extra: Partial<HelixFeature> = {}): HelixFeature => ({ id, kind: 'helix', helix: {}, ...extra })
const extrude = (id: string, profiles: string[]): PartFeature =>
  ({ id, kind: 'extrude', extrude: { sketch: profiles, distance: 10 } })
const sweep = (id: string, path: string): PartFeature =>
  ({ id, kind: 'sweep', sweep: { sketch: '', path } })

// The mutation-driven side of the same rule (picks, un-picks, the eye icon and
// the bulk toggle) lives in yamlMutations.autoHide.test.ts.
describe('visibleFeatureIds', () => {
  it('hides a sketch an extrude consumes, with no flag in the document', () => {
    // Exactly what a document saved while auto-hide was off (2026-06-13 to
    // 2026-08-29) looks like on load. It used to stay drawn.
    const features = [sketch('sk1'), extrude('ex1', [area('sk1')])]
    expect(visibleFeatureIds(features).has('sk1')).toBe(false)
  })

  it('shows a sketch nothing consumes', () => {
    const features = [sketch('sk1'), sketch('sk2'), extrude('ex1', [area('sk1')])]
    expect(visibleFeatureIds(features).has('sk2')).toBe(true)
  })

  it('hides every sketch a multi-profile extrude consumes', () => {
    const features = [sketch('sk1'), sketch('sk2'), extrude('ex1', [area('sk1'), `entity:sk2:line1`])]
    const shown = visibleFeatureIds(features)
    expect(shown.has('sk1')).toBe(false)
    expect(shown.has('sk2')).toBe(false)
  })

  it('does not draw the sketch behind a body face the open extrude profiles from', () => {
    // A real body face names its sketch's edges in the ancestry; the editor of
    // an extrude off that face must not count the sketch as its own profile.
    const face = makeAncestryQuery(['@u|u_0a3cb58fde38f980', '@ex1', '@body_ex1', '@sk1/left', '@cls_xn'], 'flatface')
    const features = [sketch('sk1'), extrude('ex1', [area('sk1')]), extrude('ex2', [face])]
    expect(visibleFeatureIds(features, { editingFeatureId: 'ex2' }).has('sk1')).toBe(false)
  })

  it('honours a consumed sketch the user showed again (stamp spent, flag cleared)', () => {
    const features = [sketch('sk1', { auto_hidden: true }), extrude('ex1', [area('sk1')])]
    expect(visibleFeatureIds(features).has('sk1')).toBe(true)
  })

  it('keeps a hidden, unconsumed sketch hidden', () => {
    expect(visibleFeatureIds([sketch('sk1', { visible: false })]).has('sk1')).toBe(false)
  })

  it('draws the open consumer its own profile sketch, and hides it once the editor closes', () => {
    const features = [sketch('sk1'), extrude('ex1', [area('sk1')])]
    expect(visibleFeatureIds(features, { editingFeatureId: 'ex1' }).has('sk1')).toBe(true)
    expect(visibleFeatureIds(features, { editingFeatureId: null }).has('sk1')).toBe(false)
  })

  it('does not draw a sketch some OTHER consumer owns while an unrelated editor is open', () => {
    const features = [sketch('sk1'), extrude('ex1', [area('sk1')]), sketch('sk2'), extrude('ex2', [area('sk2')])]
    const shown = visibleFeatureIds(features, { editingFeatureId: 'ex2' })
    expect(shown.has('sk1')).toBe(false)
    expect(shown.has('sk2')).toBe(true)
  })

  it('draws the sketch being edited even though a feature consumes it', () => {
    const features = [sketch('sk1'), extrude('ex1', [area('sk1')])]
    expect(visibleFeatureIds(features, { editingFeatureId: 'sk1', forcedVisible: ['sk1'] }).has('sk1')).toBe(true)
  })

  // The first sketch hides the planes by a document write, but picking a plane
  // for a later sketch still needs them on screen: a hidden plane is not drawn,
  // so there is nothing to click. The armed pick field shows them by derivation,
  // the same way an open consumer shows its own profile sketch.
  it('draws the hidden planes while a plane pick field is armed', () => {
    const features: PartFeature[] = [
      { id: 'Origin', kind: 'origin', visible: false },
      { id: 'Top', kind: 'plane', visible: false },
      { id: 'Front', kind: 'plane', visible: false },
      { id: 'p1', kind: 'plane', visible: false },
    ]

    expect(visibleFeatureIds(features).has('Front')).toBe(false)

    const picking = visibleFeatureIds(features, { planePickArmed: true })
    expect(picking.has('Top')).toBe(true)
    expect(picking.has('Front')).toBe(true)
    expect(picking.has('p1')).toBe(true)
    // The origin is not a plane target, so arming the field does not turn it on.
    expect(picking.has('Origin')).toBe(false)
  })

  it('does not need the plane pick flag to draw planes that are already shown', () => {
    const features: PartFeature[] = [{ id: 'Front', kind: 'plane' }]
    expect(visibleFeatureIds(features, { planePickArmed: false }).has('Front')).toBe(true)
  })

  it('a stale visible flag on a solid is inert', () => {
    const features: PartFeature[] = [
      sketch('sk1'),
      { ...extrude('ex1', [area('sk1')]), visible: false },
    ]
    // The id stays in the set: a body-producing feature is build history, and
    // its flag no longer hides anything (the 2026-11-08 every-kind eye is gone).
    expect(docVisibleFeatureIds(features).has('ex1')).toBe(true)
    expect(visibleFeatureIds(features).has('ex1')).toBe(true)
  })

  it('honours the flag only on a feature that owns an overlay', () => {
    const features: PartFeature[] = [
      { ...extrude('ex1', []), visible: false },
      { id: 'sk1', kind: 'sketch', visible: false },
      { id: 'pl1', kind: 'plane', visible: false },
    ]
    const shown = docVisibleFeatureIds(features)
    expect(shown.has('ex1')).toBe(true)
    expect(shown.has('sk1')).toBe(false)
    expect(shown.has('pl1')).toBe(false)
  })

  it('the origin honours its flag, which View options owns', () => {
    const features: PartFeature[] = [
      { id: 'Origin', kind: 'origin', visible: false },
      { id: 'Front', kind: 'plane' },
    ]
    expect(docVisibleFeatureIds(features).has('Origin')).toBe(false)
    // The armed plane pick is not an origin override: the Show row is.
    expect(visibleFeatureIds(features, { planePickArmed: true }).has('Origin')).toBe(false)
  })
})

describe('ownsVisibilityOverlay', () => {
  it('matches the visibility table plus the origin, so the two cannot drift', () => {
    // The render rule and the tree's eye table must agree: every kind whose
    // row has an eye owns an overlay, the origin owns one through View options,
    // and no other kind does.
    for (const [kind, rule] of Object.entries(FEATURE_VISIBILITY_BY_KIND)) {
      const feature = { id: 'f1', kind } as PartFeature
      expect(ownsVisibilityOverlay(feature), kind).toBe(rule.toggle || kind === 'origin')
    }
  })
})

describe('suppression is a hard skip', () => {
  it('does not draw a suppressed sketch even with its eye on', () => {
    const features = [sketch('sk1', { suppressed: true, visible: true })]
    expect(docVisibleFeatureIds(features).has('sk1')).toBe(false)
    expect(visibleFeatureIds(features).has('sk1')).toBe(false)
  })

  it('does not draw a suppressed plane or helix', () => {
    const features: PartFeature[] = [
      { id: 'Front', kind: 'plane', suppressed: true },
      { id: 'hx1', kind: 'helix', helix: {}, suppressed: true },
    ]
    expect(visibleFeatureIds(features).has('Front')).toBe(false)
    expect(visibleFeatureIds(features).has('hx1')).toBe(false)
  })

  it('no editor override resurrects a suppressed sketch', () => {
    const features = [
      sketch('sk1', { suppressed: true }),
      // A consumer whose editor is open would force its profile on screen.
      extrude('ex1', [area('sk1')]),
    ]
    expect(visibleFeatureIds(features, { forcedVisible: ['sk1'] }).has('sk1')).toBe(false)
    expect(visibleFeatureIds(features, { editingFeatureId: 'ex1' }).has('sk1')).toBe(false)
  })

  it('draws the sketch again once suppression is lifted', () => {
    const features = [sketch('sk1', { suppressed: false })]
    expect(visibleFeatureIds(features).has('sk1')).toBe(true)
  })
})

describe('hiddenSelectedBuiltinPlanes', () => {
  const hiddenBuiltins: PartFeature[] = [
    { id: 'Origin', kind: 'origin', visible: false },
    { id: 'Top', kind: 'plane', visible: false },
    { id: 'Front', kind: 'plane', visible: false },
    { id: 'Right', kind: 'plane', visible: false },
  ]

  it('names a hidden built-in plane that is selected', () => {
    expect([...hiddenSelectedBuiltinPlanes(hiddenBuiltins, new Set(['@builtin_plane_front']))])
      .toEqual(['Front'])
  })

  it('does not name a hidden built-in plane that is not selected', () => {
    expect(hiddenSelectedBuiltinPlanes(hiddenBuiltins, new Set()).size).toBe(0)
    expect(hiddenSelectedBuiltinPlanes(hiddenBuiltins, new Set(['@builtin_plane_front'])).has('Top')).toBe(false)
  })

  it('ignores the Origin and a suppressed plane even when selected', () => {
    const features: PartFeature[] = [
      { id: 'Origin', kind: 'origin', visible: false },
      { id: 'Front', kind: 'plane', visible: false, suppressed: true },
    ]
    const selected = new Set(['@builtin_origin', '@builtin_plane_front'])
    expect(hiddenSelectedBuiltinPlanes(features, selected).size).toBe(0)
  })

  it('does not need to name a plane that is already visible', () => {
    const features: PartFeature[] = [{ id: 'Front', kind: 'plane' }]
    expect(hiddenSelectedBuiltinPlanes(features, new Set(['@builtin_plane_front'])).size).toBe(0)
  })

  it('leaves visibleFeatureIds and the document rule untouched by a selection', () => {
    // The temporary display is derived in the viewport, never written into the
    // set the tree eye, Hide/Show and the page's visibility write read.
    expect(visibleFeatureIds(hiddenBuiltins).has('Front')).toBe(false)
    expect(docVisibleFeatureIds(hiddenBuiltins).has('Front')).toBe(false)
    expect(hiddenSelectedBuiltinPlanes(hiddenBuiltins, new Set(['@builtin_plane_front'])).has('Front')).toBe(true)
    expect(visibleFeatureIds(hiddenBuiltins).has('Front')).toBe(false)
    expect(docVisibleFeatureIds(hiddenBuiltins).has('Front')).toBe(false)
  })
})

describe('visibleFeatureIds treats a helix as sketch-class', () => {
  it('hides a helix a sweep uses as its path, with no flag in the document', () => {
    const features = [helix('hx1'), sweep('sw1', '@hx1')]
    expect(visibleFeatureIds(features).has('hx1')).toBe(false)
  })

  it('keeps a consumed helix shown once the user spent the one-shot hide', () => {
    const features = [helix('hx1', { auto_hidden: true }), sweep('sw1', '@hx1')]
    expect(visibleFeatureIds(features).has('hx1')).toBe(true)
  })

  it('shows the helix again when the sweep no longer uses it as a path', () => {
    const features = [helix('hx1'), sweep('sw1', '')]
    expect(visibleFeatureIds(features).has('hx1')).toBe(true)
  })

  it('keeps the consumed helix drawn while the sweep editor is open, so the path stays pickable', () => {
    const features = [helix('hx1'), sweep('sw1', '@hx1')]
    expect(visibleFeatureIds(features, { editingFeatureId: 'sw1' }).has('hx1')).toBe(true)
    expect(visibleFeatureIds(features, { editingFeatureId: null }).has('hx1')).toBe(false)
  })
})
