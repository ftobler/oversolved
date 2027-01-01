// Golden loads and field-level failures for the document boundary. The golden
// fixtures are the historical shapes the ladder exists for; the failure cases
// pin that a bad file is refused by name and field instead of reaching a
// builder.
import { describe, it, expect } from 'vitest'
import {
  CURRENT_DOC_VERSION,
  docLoadErrorMessage,
  docVersion,
  loadAssemblyDocText,
  loadDocText,
  loadPartDoc,
  loadPartDocText,
  migrate,
  MAX_ARRAY_CELLS,
  MAX_ARRAY_COUNT,
  MAX_EXPRESSION_LENGTH,
  MAX_FEATURES,
} from '@/persistence/docSchema'
import {
  ALL_HISTORICAL_ASSEMBLY_DOCS,
  ALL_HISTORICAL_PART_DOCS,
  CURRENT_V12_PART,
  LEGACY_V0_PART,
  LEGACY_V1_PART,
  UNTAGGED_ASSEMBLY_EMPTY_MATE,
} from '@/persistence/__fixtures__/historicalDocs'
import { mateFailure } from '@/utils/core/assemblyStatus'

describe('golden documents load and migrate', () => {
  for (const fixture of ALL_HISTORICAL_PART_DOCS) {
    it(`loads ${fixture.name}: ${fixture.note}`, () => {
      const result = loadPartDocText(fixture.text, { name: fixture.name })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.doc).toMatchSnapshot()
      expect(result.migrations).toMatchSnapshot()
    })
  }

  for (const fixture of ALL_HISTORICAL_ASSEMBLY_DOCS) {
    it(`loads ${fixture.name}: ${fixture.note}`, () => {
      const result = loadAssemblyDocText(fixture.text, { name: fixture.name })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      expect(result.doc).toMatchSnapshot()
      expect(result.migrations).toMatchSnapshot()
    })
  }

  it('heals every pre-versioning shape in the oldest fixture', () => {
    const result = loadPartDocText(LEGACY_V0_PART.text, { name: LEGACY_V0_PART.name })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.migrations).toEqual([
      'sketch-plane-front',
      'drop-dead-axis-constraints',
      'plural-body-picks',
      'drop-redundant-inline-step-payload',
    ])
    interface SeenFeature {
      constraints?: Array<{ id: string }>
      transform?: { bodies?: string[]; body?: string }
      delete_body?: { bodies?: string[]; body?: string }
      file_id?: string
      file_data?: string
    }
    const features = result.doc.features as unknown as SeenFeature[]
    expect(features[0].constraints!.map(c => c.id)).toEqual(['c_ok'])
    expect(features[1].transform!.bodies).toEqual(['@body_ex1'])
    expect('body' in features[1].transform!).toBe(false)
    expect(features[2].delete_body!.bodies).toEqual(['@body_ex1'])
    expect('body' in features[2].delete_body!).toBe(false)
    expect('file_data' in features[3]).toBe(false)
    expect(features[3].file_id).toBe('file-abc')
  })

  it('does not skip the heals for a version-stamped legacy document', () => {
    const result = loadPartDocText(LEGACY_V1_PART.text, { name: LEGACY_V1_PART.name })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.migrations).toEqual(['plural-body-picks'])
    const transform = (result.doc.features as Array<{ transform: { bodies: string[] } }>)[0].transform
    expect(transform.bodies).toEqual(['@body_ex2'])
  })

  it('is idempotent: reloading a migrated doc applies nothing', () => {
    const first = loadPartDocText(LEGACY_V0_PART.text)
    expect(first.ok).toBe(true)
    if (!first.ok) return
    const second = loadPartDoc(first.doc)
    expect(second.ok).toBe(true)
    if (!second.ok) return
    expect(second.migrations).toEqual([])
    expect(second.doc).toEqual(first.doc)
  })

  it('accepts a pair constraint stored with one operand, leaving the refusal to the solve', () => {
    // The bugreport's document is otherwise sound, so the loader must not lock
    // the user out of it: the row stays, the lowering names it as a warning, and
    // the unknown tile stays selectable and deletable.
    const result = loadPartDoc({
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_top',
        entities: [{ id: 'L1', kind: 'line' }, { id: 'L2', kind: 'line' }],
        initial: { L1: [-10.05, 12.08, 15.69, 12.08], L2: [-8.14, 2.11, 18.21, 8.01] },
        constraints: [{ id: 'c_equal_length_NQcN7hWJ', kind: 'equal_length', target: '$L2' }],
      }],
    }, { name: 'bugreport:unknown_constraint' })
    expect(result.ok).toBe(true)
  })

  it('accepts a constraint stored with a plane operand, leaving the refusal to the solve', () => {
    // The user's stored document must open: the row is not a load error, it is
    // a constraint the lowering names and the tile stays deletable.
    const result = loadPartDoc({
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_top',
        entities: [{ id: 'L1', kind: 'line' }, { id: 'L2', kind: 'line' }],
        initial: { L1: [0, 0, 10, 0], L2: [0, 0, 8, 6] },
        constraints: [{
          id: 'c_equal_length_5HE4ofd4', kind: 'equal_length',
          a: '@builtin_plane_top', b: '$L2',
        }],
      }],
    }, { name: 'bugreport:plane_operand' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const sketch = result.doc.features?.find(feature => feature.kind === 'sketch')
    expect(sketch).toMatchObject({
      constraints: [{
        id: 'c_equal_length_5HE4ofd4', kind: 'equal_length',
        a: '@builtin_plane_top', b: '$L2',
      }],
    })
  })

  it('accepts a variable expression stored as an old string and as a number', () => {
    // The Expression box was plain text before it was a number field, so an old
    // document stores "5"; the number field stores 5. Both are the same math.
    const result = loadPartDoc({
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [
        { id: 'a', kind: 'variable', label: 'a', variable: { expression: '5' } },
        { id: 'b', kind: 'variable', label: 'b', variable: { expression: 5 } },
      ],
    }, { name: 'variable expressions' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const features = result.doc.features as Array<{ variable: { expression: unknown } }>
    expect(features[0].variable.expression).toBe('5')
    expect(features[1].variable.expression).toBe(5)
  })

  it('strips a legacy empty derive targets list and its orientation fields', () => {
    for (const derive of [
      { source: 'src', targets: [], orientation: 'fixed', rotation: 90, flip: true },
      { source: 'src', orientation: 'fixed', rotation: 90, flip: true },
    ]) {
      const result = loadPartDoc({
        version: 10,
        kind: 'part',
        features: [{ id: 'dv1', kind: 'derive_part', derive_part: derive }],
      })
      expect(result.ok).toBe(true)
      if (!result.ok) return
      const sub = (result.doc.features![0] as { derive_part: Record<string, unknown> }).derive_part
      expect(sub).toEqual({ source: 'src' })
      for (const key of ['targets', 'orientation', 'rotation', 'flip']) {
        expect(sub, key).not.toHaveProperty(key)
      }
    }
  })

  it('refuses a legacy derive with non-empty targets naming locations and Instance Pattern', () => {
    const result = loadPartDoc({
      version: 10,
      kind: 'part',
      features: [{
        id: 'dv1', kind: 'derive_part',
        derive_part: { source: 'src', targets: ['@sk1'] },
      }],
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('features[0].derive_part.targets')
    expect(result.error.message).toContain('locations')
    expect(result.error.message).toContain('Instance Pattern')
  })

  it('keeps a stored Delete Part label instead of relabelling it', () => {
    // `Delete Part` was the default label new documents carried before the UI
    // said part. It is user text stored in the document, so the loader passes
    // it through unchanged; only new features get the `Delete Part` default.
    const result = loadPartDocText(`version: 1
kind: part
features:
  - id: db1
    kind: delete_body
    label: Delete Body
    delete_body: { bodies: ['@body_ex1'] }
`)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.doc.features![0].label).toBe('Delete Body')
  })

  it('reads empty text as the empty document an editor starts from', () => {
    const result = loadPartDocText('')
    expect(result).toEqual({ ok: true, doc: {}, migrations: [] })
  })

  it('skips unreadable features only when asked to proceed', () => {
    const doc = {
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [
        { id: 'p1', kind: 'plane' },
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: true } },
        { id: 'x1', kind: 'future_thing' },
      ],
    }
    expect(loadPartDoc(doc).ok).toBe(false)
    const loaded = loadPartDoc(doc, { skipUnreadable: true })
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    // The forward-tolerant gate keeps the unknown kind; only the unreadable
    // feature is dropped.
    expect((loaded.doc.features as Array<{ id: string }>).map(feature => feature.id)).toEqual(['p1', 'x1'])
    expect(loaded.skipped?.map(feature => feature.name)).toEqual(['extrude 1'])
  })

  it('skips an unreadable assembly feature only when asked to proceed', () => {
    const doc = {
      version: CURRENT_DOC_VERSION,
      kind: 'assembly',
      features: [
        { id: 'AssemblyOrigin', kind: 'origin' },
        { id: 'x1', kind: 'future_thing' },
      ],
    }
    expect(loadAssemblyDocText(JSON.stringify(doc)).ok).toBe(false)
    const loaded = loadAssemblyDocText(JSON.stringify(doc), { skipUnreadable: true })
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    expect((loaded.doc.features as Array<{ id: string }>).map(feature => feature.id)).toEqual(['AssemblyOrigin'])
    expect(loaded.skipped?.map(feature => feature.name)).toEqual(['future thing 1'])
  })
})

describe('the version gate', () => {
  // A stale singular body pick, the shape the plural-body-picks step heals.
  const stalePartPick = () => ({
    features: [{ id: 't1', kind: 'transform', transform: { body: '@body_ex1' } }],
  })

  it('runs a step for a document behind its target version', () => {
    const doc = stalePartPick()
    expect(migrate(doc, 1)).toEqual(['plural-body-picks'])
    expect((doc.features[0].transform as { bodies?: string[] }).bodies).toEqual(['@body_ex1'])
  })

  it('skips every step at the current version, stale keys included', () => {
    // The stamp is the document's promise that it is already current; the
    // ladder does not second-guess it, even when a healable-looking key sits
    // in the payload. The app writes the stamp only where a migration step
    // flips stored data (the mate offset sign flip) or where a drive tier
    // saves, so an older stamp from another writer is the normal case here.
    const doc = stalePartPick()
    expect(migrate(doc, CURRENT_DOC_VERSION)).toEqual([])
    expect((doc.features[0].transform as { body?: string }).body).toBe('@body_ex1')
  })

  it('the current-version fixture is stamped at CURRENT_DOC_VERSION', () => {
    const result = loadPartDocText(CURRENT_V12_PART.text, { name: CURRENT_V12_PART.name })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(docVersion(result.doc)).toBe(CURRENT_DOC_VERSION)
    expect(result.migrations).toEqual([])
  })

  it('writes Front explicitly on a legacy document sketch with no plane', () => {
    const result = loadPartDoc({
      version: 10,
      kind: 'part',
      features: [{ id: 'sk1', kind: 'sketch', entities: [{ id: 'l1', kind: 'line' }] }],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.migrations).toContain('sketch-plane-front')
    expect(result.doc.features?.[0]).toMatchObject({ id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front' })
  })

  it('leaves a current-version sketch with no plane unplaced', () => {
    const result = loadPartDoc({
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [{ id: 'sk1', kind: 'sketch', entities: [{ id: 'l1', kind: 'line' }] }],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.migrations).toEqual([])
    expect(result.doc.features?.[0]).not.toHaveProperty('plane')
  })
})

describe('loadDocText routes by the entry kind', () => {
  it('sends an assembly entry to the assembly checks and everything else to the part checks', () => {
    expect(loadDocText('kind: assembly\nfeatures: []', 'assembly').ok).toBe(true)
    expect(loadDocText('kind: part\nfeatures: []', 'part').ok).toBe(true)
    expect(loadDocText('features: []', undefined).ok).toBe(true)
    // A stamped kind the part checks would refuse is the mismatch the routing
    // exists to surface, not a payload the entry kind may override.
    const mismatch = loadDocText('kind: assembly\nfeatures: []', undefined)
    expect(mismatch.ok).toBe(false)
    if (!mismatch.ok) expect(mismatch.error.field).toBe('kind')
  })
})

describe('kind is checked against the loader', () => {
  it('a part loader refuses an assembly document by kind', () => {
    const result = loadPartDoc({ kind: 'assembly', features: [] })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('kind')
  })

  it('an assembly loader refuses a part document by kind', () => {
    const result = loadAssemblyDocText('kind: part\nfeatures: []')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('kind')
  })

  it('refuses an unsupported stamped kind', () => {
    const result = loadPartDocText('kind: drawing\nfeatures: []')
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('kind')
  })

  it('accepts a kind-less part payload', () => {
    const result = loadPartDocText('features: []')
    expect(result.ok).toBe(true)
  })

  it('accepts a kind-less assembly payload and stamps its kind', () => {
    const result = loadAssemblyDocText('features: []')
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.doc.kind).toBe('assembly')
    expect(result.migrations).toEqual(['assembly-kind-stamp'])
  })

  it('loads an untagged assembly whose mate was never picked', () => {
    const result = loadAssemblyDocText(UNTAGGED_ASSEMBLY_EMPTY_MATE.text, {
      name: UNTAGGED_ASSEMBLY_EMPTY_MATE.name,
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const mate = (result.doc.features ?? []).find(f => f.kind === 'mate')?.mate
    expect(mate?.ref_a).toEqual({ part: '', anchor: '' })
    expect(mate?.ref_b).toEqual({ part: '', anchor: '' })
    // The loaded document reads as incomplete, not as a lost row: the tree's
    // mark keys off the empty refs the document still carries.
    expect(mateFailure('m1', null, mate!)).toMatchObject({
      failed: true, cause: 'incomplete', message: 'Pick both references.',
    })
  })
})

describe('shape failures name the document and the field', () => {
  const partWith = (feature: Record<string, unknown>) =>
    loadPartDoc({ version: 1, kind: 'part', features: [feature] }, { name: 'Broken Bracket' })

  it('rejects a non-mapping payload', () => {
    for (const raw of ['text', 3, [1, 2]]) {
      const result = loadPartDoc(raw, { name: 'Odd' })
      expect(result.ok).toBe(false)
      if (result.ok) continue
      expect(result.error.field).toBe('document')
    }
  })

  it('rejects a feature without an id or kind', () => {
    const noId = partWith({ kind: 'sketch' })
    expect(noId.ok).toBe(false)
    if (!noId.ok) expect(noId.error.field).toBe('features[0].id')
    const noKind = partWith({ id: 'sk1' })
    expect(noKind.ok).toBe(false)
    if (!noKind.ok) expect(noKind.error.field).toBe('features[0].kind')
  })

  it('rejects NaN and Infinity numeric fields with the exact path', () => {
    const nan = partWith({ id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: NaN } })
    expect(nan.ok).toBe(false)
    if (!nan.ok) expect(nan.error.field).toBe('features[0].extrude.distance')
    const inf = partWith({ id: 't1', kind: 'transform', transform: { bodies: ['@b1'], scale: Infinity } })
    expect(inf.ok).toBe(false)
    if (!inf.ok) expect(inf.error.field).toBe('features[0].transform.scale')
  })

  it('rejects non-finite coordinate arrays', () => {
    const result = partWith({
      id: 'sk1',
      kind: 'sketch',
      initial: { line1: [0, 0, NaN, 0] },
      entities: [{ id: 'line1', kind: 'line' }],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.field).toBe('features[0].initial.line1[2]')
  })

  it('accepts expression strings in numeric fields', () => {
    const result = partWith({ id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: '50 + 25' } })
    expect(result.ok).toBe(true)
  })

  it('carries the name, the field and the raw text in the report', () => {
    const result = loadPartDocText('features:\n  - id: ex1\n    kind: extrude\n    extrude:\n      distance: .nan\n', { name: 'Bracket' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.docName).toBe('Bracket')
    expect(result.error.field).toBe('features[0].extrude.distance')
    expect(result.error.rawText).toContain('distance: .nan')
    expect(docLoadErrorMessage(result.error)).toContain('"Bracket" at features[0].extrude.distance')
  })

  it('reports unparseable YAML without throwing', () => {
    const result = loadPartDocText('[unparseable', { name: 'Junk' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('document')
    expect(result.error.rawText).toBe('[unparseable')
  })
})

describe('the third extrude termination survives the loader', () => {
  it('accepts termination through_all and re-exports it unchanged', () => {
    // Both enums must move together: the part-document schema serves the value
    // and checkExtrude is the gate loadPartDocText opens documents through, so a
    // fix that updates only partDocSchema.ts refuses the saved document here.
    const result = loadPartDocText(
      'version: 1\n' +
      'kind: part\n' +
      'features:\n' +
      '  - id: ex1\n' +
      '    kind: extrude\n' +
      '    extrude:\n' +
      '      sketch: "@sk1"\n' +
      '      distance: 1\n' +
      '      operation: cut\n' +
      '      termination: through_all\n',
      { name: 'Through All' },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const feature = (result.doc.features as Array<{ extrude: Record<string, unknown> }>)[0]
    expect(feature.extrude.termination).toBe('through_all')
    expect(feature.extrude).not.toHaveProperty('distance')
  })

  it('normalizes a stale distance and depth off a loaded through_all extrude', () => {
    // A document written before the add path dropped the distance still opens.
    // The loader settles it to the clean form, at every version stamp, so the
    // next save carries no value the hidden field can warn about. Loading is not
    // a user edit and records no migration, only the healed document.
    for (const version of [1, CURRENT_DOC_VERSION]) {
      const result = loadPartDoc({
        version,
        kind: 'part',
        features: [{
          id: 'ex1', kind: 'extrude',
          extrude: { sketch: '@sk1', distance: 5, depth: 7, operation: 'cut', termination: 'through_all' },
        }],
      }, { name: 'Stale Through All' })
      expect(result.ok, String(version)).toBe(true)
      if (!result.ok) continue
      const extra = (result.doc.features as Array<{ extrude: Record<string, unknown> }>)[0].extrude
      expect(extra.termination).toBe('through_all')
      expect(extra).not.toHaveProperty('distance')
      expect(extra).not.toHaveProperty('depth')
      expect(result.migrations).toEqual([])
      const reloaded = loadPartDoc(result.doc)
      expect(reloaded.ok).toBe(true)
      if (!reloaded.ok) continue
      expect(reloaded.doc).toEqual(result.doc)
    }
  })

  it('accepts a through_all extrude with no distance and keeps it absent', () => {
    const result = loadPartDoc({
      version: 1,
      kind: 'part',
      features: [{
        id: 'ex1', kind: 'extrude',
        extrude: { sketch: '@sk1', operation: 'cut', termination: 'through_all' },
      }],
    }, { name: 'Through All Bare' })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const extra = (result.doc.features as Array<{ extrude: Record<string, unknown> }>)[0].extrude
    expect(extra).not.toHaveProperty('distance')
  })

  it('reads the legacy depth spelling as the required distance', () => {
    // A pre-rename document stored the same field as `depth`; requiring
    // `distance` by name would refuse a document the kernel still solves.
    for (const termination of [undefined, 'blind']) {
      const result = loadPartDoc({
        version: 1,
        kind: 'part',
        features: [{
          id: 'ex1', kind: 'extrude',
          extrude: {
            sketch: '@sk1', depth: 5, operation: 'cut',
            ...(termination === undefined ? {} : { termination }),
          },
        }],
      }, { name: 'Legacy Depth' })
      expect(result.ok, String(termination)).toBe(true)
      if (!result.ok) continue
      const extra = (result.doc.features as Array<{ extrude: Record<string, unknown> }>)[0].extrude
      expect(extra.depth).toBe(5)
      expect(extra).not.toHaveProperty('distance')
    }
  })

  it('now refuses a blind extrude with no distance', () => {
    // A blind extrude sizes itself from the field, so the absence is a missing
    // requirement, not the through_all contract. The schema already said
    // `distance` was required, but checkExtrude did not enforce it before this
    // branch; the format is tightened here deliberately, and a kernel default
    // of 1 no longer builds a part nobody authored.
    for (const termination of [undefined, 'blind', 'up_to']) {
      const result = loadPartDoc({
        version: 1,
        kind: 'part',
        features: [{
          id: 'ex1', kind: 'extrude',
          extrude: {
            sketch: '@sk1', operation: 'cut',
            ...(termination === undefined ? {} : { termination }),
          },
        }],
      }, { name: 'Blind Bare' })
      expect(result.ok, String(termination)).toBe(false)
      if (result.ok) throw new Error(`expected a refusal for ${String(termination)}`)
      expect(result.error.field).toBe('features[0].extrude.distance')
    }
  })
})

describe('constraint operands carry the real wire and dict forms', () => {
  const partWithConstraints = (constraints: Array<Record<string, unknown>>) =>
    loadPartDoc({
      version: 1,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        entities: [{ id: 'bottom', kind: 'line' }, { id: 'right', kind: 'line' }],
        constraints,
      }],
    }, { name: 'Operands' })

  it('accepts the dict operands the oracle recipes write', () => {
    const result = partWithConstraints([
      { id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'end' }, b: { entity: 'right', point: 'start' } },
      { id: 'c2', kind: 'horizontal', target: { entity: 'bottom' } },
    ])
    expect(result.ok).toBe(true)
  })

  it('accepts string operands and the external_xy origin form', () => {
    const result = partWithConstraints([
      { id: 'c1', kind: 'coincident', a: '$bottomend', b: '@builtin_origin' },
      { id: 'c2', kind: 'coincident', a: '$bottomstart', b: { external_xy: [0, 0] } },
    ])
    expect(result.ok).toBe(true)
  })

  it('accepts an ngon member list of operands and the lowered role/ref list', () => {
    const result = partWithConstraints([
      { id: 'c1', kind: 'ngon', refs: ['$bottom', { entity: 'right' }], circle: '$bottom' },
      { id: 'c2', kind: 'ngon', refs: [{ role: 'a', ref: { entity: 'bottom' } }] },
    ])
    expect(result.ok).toBe(true)
  })

  it('refuses malformed operands by field', () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ id: 'c1', kind: 'coincident', a: { entity: 5 } }, 'features[0].constraints[0].a.entity'],
      [{ id: 'c1', kind: 'coincident', a: { point: 'start' } }, 'features[0].constraints[0].a.entity'],
      [{ id: 'c1', kind: 'coincident', a: { external_xy: [0] } }, 'features[0].constraints[0].a.external_xy'],
      [{ id: 'c1', kind: 'coincident', a: { entity: 'bottom', point: 'middle' } }, 'features[0].constraints[0].a.point'],
      [{ id: 'c1', kind: 'dock', point: '$bottomstart', host: 5 }, 'features[0].constraints[0].host'],
      [{ id: 'c1', kind: 'fixed', target: { entity: 'bottom' }, axis: 5 }, 'features[0].constraints[0].axis'],
      [{ id: 'c1', kind: 'ngon', refs: [{ role: 'a' }] }, 'features[0].constraints[0].refs[0].ref'],
      [{ id: 'c1', kind: 'ngon', refs: [{ ref: '$bottom' }] }, 'features[0].constraints[0].refs[0].role'],
    ]
    for (const [constraint, field] of cases) {
      const result = partWithConstraints([constraint])
      expect(result.ok, `${field} should be refused`).toBe(false)
      if (!result.ok) expect(result.error.field).toBe(field)
    }
  })
})

describe('hostile sizes are capped before the builder', () => {
  it('rejects an array count of 1e9 before it can expand', () => {
    const result = loadPartDoc({
      version: 1,
      kind: 'part',
      features: [{ id: 'a1', kind: 'pattern', pattern: { source_body: '@b1', mode: 'rectangular', count_x: 1e9 } }],
    }, { name: 'Hostile' })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('features[0].linear_pattern.count')
    expect(result.error.message).toContain(String(MAX_ARRAY_COUNT))
  })

  it('rejects an expression count that evaluates past the cap', () => {
    const result = loadPartDoc({
      version: 1,
      kind: 'part',
      features: [{ id: 'a1', kind: 'pattern', pattern: { mode: 'rectangular', count_x: '10 * 1e8' } }],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.field).toBe('features[0].linear_pattern.count')
  })

  it('rejects a count pair whose product would hang the worker', () => {
    const result = loadPartDoc({
      version: 1,
      kind: 'part',
      features: [{ id: 'a1', kind: 'pattern', pattern: { mode: 'rectangular', count_x: 900, count_y: 900 } }],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.message).toContain(String(MAX_ARRAY_CELLS))
  })

  it('rejects a sparse billion-entry features list without walking it', () => {
    const features: unknown[] = []
    features.length = 1e9
    const result = loadPartDoc({ kind: 'part', features }, { name: 'Sparse' })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.message).toContain(String(MAX_FEATURES))
  })

  it('rejects an oversized entities list without walking it', () => {
    const entities: unknown[] = []
    entities.length = 1e9
    const result = loadPartDoc({
      version: 1,
      kind: 'part',
      features: [{ id: 'sk1', kind: 'sketch', entities }],
    })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.field).toBe('features[0].entities')
  })

  it('tolerates unknown keys, deep nesting included', () => {
    let nested: Record<string, unknown> = {}
    const root = nested
    for (let i = 0; i < 100_000; i++) {
      nested.child = {}
      nested = nested.child as Record<string, unknown>
    }
    const result = loadPartDoc({ version: 1, kind: 'part', features: [], junk: root })
    expect(result.ok).toBe(true)
  })

  it('accepts unknown feature kinds, prototype names included', () => {
    const result = loadPartDoc({
      version: 1,
      kind: 'part',
      features: [{ id: 'x1', kind: '__proto__' }, { id: 'x2', kind: 'future_thing' }],
    })
    expect(result.ok).toBe(true)
  })

  it('accepts a count inside the cap', () => {
    const result = loadPartDoc({
      version: 1,
      kind: 'part',
      features: [{ id: 'a1', kind: 'pattern', pattern: { source_body: '@b1', mode: 'rectangular', count_x: 10, count_y: 5 } }],
    })
    expect(result.ok).toBe(true)
  })

  it('loads an extrude taper and keeps it on the re-serialised document', () => {
    const result = loadPartDoc({
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [
        { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities: [], constraints: [] },
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 10, taper: 15 } },
      ],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const extrude = (result.doc.features![1] as { extrude: { taper?: number } }).extrude
    expect(extrude.taper).toBe(15)
    const serialised = JSON.parse(JSON.stringify(result.doc)) as {
      features: Array<{ extrude: { taper?: number } }>
    }
    expect(serialised.features[1].extrude.taper).toBe(15)
  })

  it('leaves an unauthored taper absent', () => {
    const result = loadPartDoc({
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [
        { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities: [], constraints: [] },
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 10 } },
      ],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const extrude = (result.doc.features![1] as { extrude: Record<string, unknown> }).extrude
    expect('taper' in extrude).toBe(false)
  })

  it('rejects a taper that is not a number or an expression string', () => {
    for (const taper of [{}, [1], true]) {
      const result = loadPartDoc({
        version: CURRENT_DOC_VERSION,
        kind: 'part',
        features: [
          { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities: [], constraints: [] },
          { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 10, taper } },
        ],
      })
      expect(result.ok, JSON.stringify(taper)).toBe(false)
      if (result.ok) continue
      expect(result.error.field).toBe('features[1].extrude.taper')
      expect(result.error.message).toContain('number or an expression string')
    }
  })

  it('rejects a taper expression longer than the cap', () => {
    const result = loadPartDoc({
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [
        { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities: [], constraints: [] },
        {
          id: 'ex1', kind: 'extrude',
          extrude: { sketch: '@sk1', distance: 10, taper: '1'.repeat(MAX_EXPRESSION_LENGTH + 1) },
        },
      ],
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('features[1].extrude.taper')
    expect(result.error.message).toContain(String(MAX_EXPRESSION_LENGTH))
  })

  it('treats an empty taper as absent, not zero', () => {
    const result = loadPartDoc({
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [
        { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities: [], constraints: [] },
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 10, taper: '' } },
      ],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const extrude = (result.doc.features![1] as { extrude: Record<string, unknown> }).extrude
    expect('taper' in extrude).toBe(false)
    const serialised = JSON.parse(JSON.stringify(result.doc)) as {
      features: Array<{ extrude: Record<string, unknown> }>
    }
    expect('taper' in serialised.features[1].extrude).toBe(false)
  })

  it('loads an extrude twist and keeps it on the re-serialised document', () => {
    const result = loadPartDoc({
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [
        { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities: [], constraints: [] },
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 40, twist: 90 } },
      ],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const extrude = (result.doc.features![1] as { extrude: { twist?: number } }).extrude
    expect(extrude.twist).toBe(90)
    const serialised = JSON.parse(JSON.stringify(result.doc)) as {
      features: Array<{ extrude: { twist?: number } }>
    }
    expect(serialised.features[1].extrude.twist).toBe(90)
  })

  it('leaves an unauthored twist absent', () => {
    const result = loadPartDoc({
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [
        { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities: [], constraints: [] },
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 10 } },
      ],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const extrude = (result.doc.features![1] as { extrude: Record<string, unknown> }).extrude
    expect('twist' in extrude).toBe(false)
  })

  it('rejects a twist that is not a number or an expression string', () => {
    for (const twist of [{}, [1], true]) {
      const result = loadPartDoc({
        version: CURRENT_DOC_VERSION,
        kind: 'part',
        features: [
          { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities: [], constraints: [] },
          { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 10, twist } },
        ],
      })
      expect(result.ok, JSON.stringify(twist)).toBe(false)
      if (result.ok) continue
      expect(result.error.field).toBe('features[1].extrude.twist')
      expect(result.error.message).toContain('number or an expression string')
    }
  })

  it('treats an empty twist as absent, not zero', () => {
    const result = loadPartDoc({
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [
        { id: 'sk1', kind: 'sketch', plane: '@builtin_plane_front', entities: [], constraints: [] },
        { id: 'ex1', kind: 'extrude', extrude: { sketch: '@sk1', distance: 10, twist: '' } },
      ],
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const extrude = (result.doc.features![1] as { extrude: Record<string, unknown> }).extrude
    expect('twist' in extrude).toBe(false)
    const serialised = JSON.parse(JSON.stringify(result.doc)) as {
      features: Array<{ extrude: Record<string, unknown> }>
    }
    expect('twist' in serialised.features[1].extrude).toBe(false)
  })

  it('refuses a constraint kind no lowering or wire code names', () => {
    // lowerSketch fails loud on a kind it cannot encode, and nothing lowers
    // `perpendicular`, so a hand-edited kind must be refused here by field
    // rather than fault a solve later.
    const result = loadPartDoc({
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_front',
        entities: [{ id: 'l1', kind: 'line' }],
        constraints: [{ id: 'c1', kind: 'perpendicular', a: '$l1' }],
      }],
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error.field).toBe('features[0].constraints[0].kind')
    expect(result.error.message).toContain('perpendicular')
  })

  it('accepts the document-only kinds the lowering handles', () => {
    const result = loadPartDoc({
      version: CURRENT_DOC_VERSION,
      kind: 'part',
      features: [{
        id: 'sk1',
        kind: 'sketch',
        plane: '@builtin_plane_front',
        entities: [
          { id: 'l1', kind: 'line' }, { id: 'l2', kind: 'line' }, { id: 'l3', kind: 'line' },
          { id: 'p1', kind: 'point' },
        ],
        constraints: [
          { id: 'c_colinear', kind: 'colinear', a: '$l1', b: '$l2' },
          { id: 'c_projection', kind: 'projection', target: '$l3', source: '?1;@u|x' },
          { id: 'c_ngon', kind: 'ngon', refs: ['$l1', '$l2', '$l3'] },
          { id: 'c_dock', kind: 'dock', point: '$p1xy', host: 'c_ngon' },
        ],
      }],
    })
    expect(result.ok).toBe(true)
  })
})
