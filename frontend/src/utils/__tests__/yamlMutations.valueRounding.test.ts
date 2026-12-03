import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { stringify } from 'yaml'
import type { PartDoc, PlaneDefInput } from '@/types/cad'
import {
  applyAddExtrude,
  applyAddRevolve,
  applyAddFillet,
  applyAddChamfer,
  applyAddShell,
  applyAddPattern,
  applyAddHole,
  applyAddPlane,
  applyAddEntity,
  applySetExtrudeField,
  applySetHelixField,
  applySetHoleField,
  applySetShellField,
  applySetMoveFaceField,
  applySetTransformField,
  applySetLinearPatternField,
  applySetCircularPatternField,
  applySetPlaneDefinitionField,
  applySetConstraintValue,
} from '@/utils/yamlMutations'
import { round } from '@/utils/yamlMutations/helpers'
import { featureAt, featureById } from '@/testing/featureAccess'

// One stored precision for a feature number and a sketch seed. The sketch
// mutators already persisted their seeds through round (helpers.ts, 1e-6);
// feature writes stored the authored float verbatim, so one drag could spell
// 0.351324 in a profile and 0.351324026 in the feature built from it. The
// feature side of a part document now crosses the same boundary. Constraint
// dimension values use the same grid too, and an assembly mate's params are
// written outside yamlMutations.
const MESSY = 0.351324026
const MESSY_ROUNDED = 0.351324

const extrude0 = (doc: PartDoc) => featureAt(doc, 0, 'extrude').extrude
const revolve0 = (doc: PartDoc) => featureAt(doc, 0, 'revolve').revolve
const fillet0 = (doc: PartDoc) => featureAt(doc, 0, 'fillet').fillet
const chamfer0 = (doc: PartDoc) => featureAt(doc, 0, 'chamfer').chamfer
const shell0 = (doc: PartDoc) => featureAt(doc, 0, 'shell').shell
const helix0 = (doc: PartDoc) => featureAt(doc, 0, 'helix').helix
const plane0 = (doc: PartDoc) => featureAt(doc, 0, 'plane').definition!

describe('feature value rounding', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  describe('the boundary helper', () => {
    // A tiny negative reached the YAML as `-0`, the spelling this repo folds away
    // everywhere else (builderHash, the fuzz harness). A huge finite input
    // overflows `v * 1e6` to Infinity, so its vetted spelling is kept.
    it('folds -0 into the spelling the document persists', () => {
      expect(Object.is(round(-3e-7), 0)).toBe(true)
      expect(stringify({ v: round(-3e-7) })).toBe('v: 0\n')
    })

    it('never turns a finite input non-finite', () => {
      expect(round(1e303)).toBe(1e303)
    })

    // The finiteness gates beside every caller stay the gate.
    it('leaves NaN for those gates to refuse', () => {
      expect(Number.isNaN(round(NaN))).toBe(true)
    })
  })

  describe('adds store the rounded spelling', () => {
    it('applyAddExtrude rounds its distance', () => {
      const doc: PartDoc = { features: [] }
      applyAddExtrude(doc, 'ex1', undefined, '$sk1', MESSY)
      expect(extrude0(doc).distance).toBe(MESSY_ROUNDED)
    })

    it('applyAddRevolve rounds its angle', () => {
      const doc: PartDoc = { features: [] }
      applyAddRevolve(doc, 'rv1', undefined, '$sk1', MESSY)
      expect(revolve0(doc).angle).toBe(MESSY_ROUNDED)
    })

    // These three take a NumberOrExpr straight into the def literal, so they are
    // the paths where a messy authored radius or thickness actually bypassed
    // setFeatureField.
    it('applyAddFillet rounds a messy radius', () => {
      const doc: PartDoc = { features: [] }
      applyAddFillet(doc, 'fl1', undefined, ['$e1'], MESSY)
      expect(fillet0(doc).radius).toBe(MESSY_ROUNDED)
    })

    it('applyAddChamfer rounds a messy distance', () => {
      const doc: PartDoc = { features: [] }
      applyAddChamfer(doc, 'ch1', undefined, ['$e1'], MESSY)
      expect(chamfer0(doc).distance).toBe(MESSY_ROUNDED)
    })

    it('applyAddShell rounds a messy thickness', () => {
      const doc: PartDoc = { features: [] }
      applyAddShell(doc, 'sh1', undefined, ['$f1'], MESSY)
      expect(shell0(doc).thickness).toBe(MESSY_ROUNDED)
    })

    it('a one-call hole add rounds its depth', () => {
      const doc: PartDoc = { features: [] }
      applyAddHole(doc, 'ho1', undefined, { depth: MESSY })
      expect(featureById(doc, 'ho1', 'hole').hole.depth).toBe(MESSY_ROUNDED)
    })

    it('a numeric tuple rounds per component and keeps its zero components', () => {
      const doc: PartDoc = { features: [{ id: 'tr1', kind: 'transform', transform: { bodies: [] } }] }
      applySetTransformField(doc, 'tr1', 'translation', [MESSY, 0, 10.0000004])
      expect(featureAt(doc, 0, 'transform').transform.translation).toEqual([MESSY_ROUNDED, 0, 10])
    })
  })

  describe('setters and inline adds spell the same value', () => {
    it('a setter path rounds the stored value', () => {
      const doc: PartDoc = { features: [{ id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 10 } }] }
      applySetExtrudeField(doc, 'ex1', 'distance', MESSY)
      expect(extrude0(doc).distance).toBe(MESSY_ROUNDED)
    })

    it('an inline add field lands rounded through the setter funnel', () => {
      const doc: PartDoc = { features: [] }
      applyAddPattern(doc, 'ar1', undefined, { pitch: MESSY })
      expect(featureAt(doc, 0, 'linear_pattern').linear_pattern.pitch).toBe(MESSY_ROUNDED)
    })

    // A plane offset feeds the solver exactly like a feature distance, so it
    // carries the same precision.
    it('a plane definition rounds its offset', () => {
      const added: PartDoc = { features: [] }
      applyAddPlane(added, 'pl1', undefined, { mode: 'offset', plane: '@builtin_plane_front', offset: MESSY })
      expect(plane0(added).offset).toBe(MESSY_ROUNDED)
      const set: PartDoc = { features: [{ id: 'pl1', kind: 'plane', definition: { mode: 'offset', offset: 5 } }] }
      applySetPlaneDefinitionField(set, 'pl1', 'offset', MESSY)
      expect(plane0(set).offset).toBe(MESSY_ROUNDED)
    })

    // The gate is a NUMBER gate. A null on a plane definition field is the
    // spelling the drive wire refuses (this applier has no deleting branch), and
    // it must still land verbatim: rounding work must not swallow it into a
    // refusal of its own.
    it('leaves a null plane definition value to the wire refusal that covers it', () => {
      const doc: PartDoc = { features: [{ id: 'pl1', kind: 'plane', definition: { mode: 'offset', offset: 5 } }] }
      applySetPlaneDefinitionField(doc, 'pl1', 'offset', null as unknown as string)
      expect(plane0(doc).offset).toBeNull()
    })

    // The add copies the definition it rounds: a journaled add_plane replays its
    // payload, and rounding it in place would rewrite the journal's record.
    it('an add rounds a copy, not the payload it was given', () => {
      const definition: PlaneDefInput = { mode: 'offset', offset: MESSY }
      const doc: PartDoc = { features: [] }
      applyAddPlane(doc, 'pl1', undefined, definition)
      expect(definition.offset).toBe(MESSY)
      expect(plane0(doc).offset).toBe(MESSY_ROUNDED)
    })

    // The origin_rotation origin and angle cross the same boundary from the add
    // side (the setter has no spelling for them), and a component that is not a
    // number, the world axis letter, is left exactly as authored.
    it('rounds a plane origin vector and its angle on the add path', () => {
      const definition: PlaneDefInput = { mode: 'origin_rotation', origin: [MESSY, 0, 1], rotation_axis: 'z', rotation_angle: MESSY }
      const doc: PartDoc = { features: [] }
      applyAddPlane(doc, 'pl1', undefined, definition)
      const plane = plane0(doc)
      expect(plane.origin).toEqual([MESSY_ROUNDED, 0, 1])
      expect(plane.rotation_angle).toBe(MESSY_ROUNDED)
      expect(plane.rotation_axis).toBe('z')
      expect(definition.origin).toEqual([MESSY, 0, 1])
    })

    // The invariant the feature is about, spelled through both writers: a circle
    // seed and an extrude distance authored from the same drag value store the
    // same number.
    it('a sketch seed and a feature distance spell one authored value alike', () => {
      const doc: PartDoc = {
        features: [{ id: 'sk1', kind: 'sketch', entities: [], initial: {}, constraints: [] }],
      }
      applyAddEntity(doc, 'sk1', 'circle', [0, 0, MESSY], 'c1')
      applyAddExtrude(doc, 'ex1', undefined, '@sk1/area1', MESSY)
      expect(featureAt(doc, 0, 'sketch').initial!.c1[2]).toBe(
        featureById(doc, 'ex1', 'extrude').extrude.distance,
      )
    })

    // A clean authored value must survive byte-identically: a re-spelled 25.7
    // would read as a change to every save-identity and checkpoint-hash guard.
    it('leaves a clean value byte-identical', () => {
      const doc: PartDoc = { features: [{ id: 'ex1', kind: 'extrude', extrude: { sketch: [], distance: 1 } }] }
      applySetExtrudeField(doc, 'ex1', 'distance', 25.7)
      expect(extrude0(doc).distance).toBe(25.7)
      applySetExtrudeField(doc, 'ex1', 'distance', 0.1 + 0.2)
      expect(extrude0(doc).distance).toBe(0.3)  // the round also cleans f64 noise out of stored docs
    })

    // NumberOrExpr fields may hold a string expression; only a numeric write is a
    // number to round, and an expression must reach the evaluator untouched.
    it('leaves an expression string untouched', () => {
      const doc: PartDoc = { features: [{ id: 'hx1', kind: 'helix', helix: {} }] }
      applySetHelixField(doc, 'hx1', 'pitch', 'width * 0.351324026')
      expect(helix0(doc).pitch).toBe('width * 0.351324026')
    })
  })

  // A magnitude below the stored precision is not a value the document can hold:
  // it quantizes to zero, which is what every other stored number does. That is
  // right for the fields whose loader rule admits zero (a move-face distance is
  // signed and 0 is its identity) and wrong for the ones that do not, so those
  // carry their own gate beside the round.
  describe('what a sub-precision magnitude becomes', () => {
    it('quantizes to zero where zero is a legal authored value', () => {
      const doc: PartDoc = { features: [{ id: 'mf1', kind: 'move_face', move_face: { faces: [], distance: 5 } }] }
      applySetMoveFaceField(doc, 'mf1', 'distance', 1e-7)
      expect(featureAt(doc, 0, 'move_face').move_face.distance).toBe(0)
    })

    // The loader holds shell.thickness strictly positive, so the zero a
    // sub-micron thickness quantizes to is a document that cannot reopen.
    it('refuses a shell thickness the loader would refuse', () => {
      const doc: PartDoc = { features: [{ id: 'sh1', kind: 'shell', shell: { faces: [], thickness: 1 } }] }
      applySetShellField(doc, 'sh1', 'thickness', 3e-7)
      applySetShellField(doc, 'sh1', 'thickness', -2)
      expect(shell0(doc).thickness).toBe(1)
      applyAddShell(doc, 'sh2', undefined, ['$f1'], 3e-7)
      expect(doc.features).toHaveLength(1)
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('must be positive'))
    })

    // A helix angle is parametrisation-bound to the open interval (0, 90); the
    // round can land an authored 89.99999994 exactly on the degenerate end.
    it('refuses a helix angle the round lands on a degenerate end', () => {
      const doc: PartDoc = { features: [{ id: 'hx1', kind: 'helix', helix: { helix_angle: 30 } }] }
      applySetHelixField(doc, 'hx1', 'helix_angle', 89.99999994)
      expect(helix0(doc).helix_angle).toBe(30)
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('between 0 and 90'))
      applySetHelixField(doc, 'hx1', 'helix_angle', 45)
      expect(helix0(doc).helix_angle).toBe(45)
      // The other end of the interval: a magnitude below the stored precision
      // rounds to 0, and 0 is the end the loader also holds out.
      applySetHelixField(doc, 'hx1', 'helix_angle', 1e-7)
      expect(helix0(doc).helix_angle).toBe(45)
    })
  })

  describe('a pattern count is judged on the authored value', () => {
    // The round would heal a float-noise count into the legal integer the user
    // did not author; the setter already refused it, so the add must too.
    it('refuses a float-noise count on both paths', () => {
      const added: PartDoc = { features: [] }
      applyAddPattern(added, 'ar1', undefined, { count: 4.0000004 })
      expect(added.features).toHaveLength(0)
      const set: PartDoc = { features: [{ id: 'ar2', kind: 'linear_pattern', linear_pattern: { subject: 'body', count: 2, pitch: 5 } }] }
      applySetLinearPatternField(set, 'ar2', 'count', 4.0000004)
      expect(featureById(set, 'ar2', 'linear_pattern').linear_pattern.count).toBe(2)
    })

    it('refuses a fractional inline count on both paths', () => {
      const added: PartDoc = { features: [] }
      applyAddPattern(added, 'ar1', undefined, { count: 2.4 })
      applyAddPattern(added, 'ca1', undefined, { mode: 'circular', count: 3.5 })
      expect(added.features).toHaveLength(0)
    })

    // The circular mode's own setter, the path an edit of an existing pattern uses.
    it('refuses a fractional count on the circular setter too', () => {
      const set: PartDoc = { features: [{ id: 'ca1', kind: 'circular_pattern', circular_pattern: { subject: 'body', count: 6 } }] }
      applySetCircularPatternField(set, 'ca1', 'count', 3.5)
      expect(featureById(set, 'ca1', 'circular_pattern').circular_pattern.count).toBe(6)
    })

    // The pair cap is judged on the authored pair, not on rounded stand-ins.
    it('judges a rectangular pair against the cells cap', () => {
      const doc: PartDoc = { features: [] }
      applyAddPattern(doc, 'ar1', undefined, { mode: 'rectangular', count_x: 999, count_y: 999 })
      expect(doc.features).toHaveLength(0)
      applyAddPattern(doc, 'ar2', undefined, { mode: 'rectangular', count_x: 1000 })
      expect(featureAt(doc, 0, 'linear_pattern').linear_pattern.count_2).toBe(2)
    })

    // A non-finite count stays the finiteness gate's job: it drops the key and
    // the seeded default stands, exactly as it did before the rounding boundary.
    it('lets the finiteness gate handle a non-finite inline count', () => {
      const doc: PartDoc = { features: [] }
      applyAddPattern(doc, 'ar1', undefined, { count: NaN })
      expect(featureAt(doc, 0, 'linear_pattern').linear_pattern.count).toBe(2)
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('refusing count'))
    })
  })

  describe('the gates beside the round keep refusing', () => {
    it('keeps refusing a non-finite value beside the round', () => {
      const doc: PartDoc = { features: [{ id: 'ho1', kind: 'hole', hole: { sketch: '', diameter: 10, depth_mode: 'blind', depth: 20 } }] }
      applySetHoleField(doc, 'ho1', 'depth', NaN)
      expect(featureById(doc, 'ho1', 'hole').hole.depth).toBe(20)
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('not a finite number'))
    })

    // A dimension value now uses the same 1e-6 quantum as every other stored
    // scalar, through the same -0 folding, so no document writer stores `-0`.
    it('folds -0 in the dimension spelling too', () => {
      const doc: PartDoc = {
        features: [{
          id: 'sk1',
          kind: 'sketch',
          entities: [],
          initial: {},
          constraints: [{ id: 'c1', kind: 'distance', a: 'entity:sk1:e1', b: 'entity:sk1:e2', value: 5 }],
        }],
      }
      applySetConstraintValue(doc, 'sk1', 'c1', -3e-7)
      const c = featureAt(doc, 0, 'sketch').constraints![0]
      expect(Object.is(c.value, 0)).toBe(true)
    })
  })

  describe('a refusal leaves the document as it was', () => {
    // Each add checks the numbers of the def it just built before pushing it, so
    // a refused add stores no half-built feature.
    it('drops a refused fillet, hole and shell add', () => {
      const doc: PartDoc = { features: [] }
      applyAddFillet(doc, 'fl1', undefined, ['$e1'], NaN)
      applyAddHole(doc, 'ho1', undefined, { diameter: Infinity })
      applyAddShell(doc, 'sh1', undefined, ['$f1'], -2)
      expect(doc.features).toHaveLength(0)
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('refusing radius'))
    })

    // applyAddPlane opens the features array only once its definition is known to
    // apply, so a refusal on a document that has none leaves it key-less.
    it('leaves a document without a features array untouched', () => {
      const doc: PartDoc = {}
      applyAddPlane(doc, 'pl1', undefined, { mode: 'offset', plane: '@builtin_plane_front', offset: NaN })
      expect(doc.features).toBeUndefined()
    })
  })
})
