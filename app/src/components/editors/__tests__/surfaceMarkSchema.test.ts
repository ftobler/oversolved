// The surface mark card's fields: picked cylinder faces, the shared thread size
// controls writing the tagged mark, the detected side read from the solve, and
// the run length controls. It writes no diameter.
import { describe, it, expect } from 'vitest'
import { SURFACE_MARK_SCHEMA } from '@/components/editors/featureEditorSchemas'
import type {
  CheckboxFieldDef, NumberFieldDef, PickFieldDef, SelectFieldDef, TextFieldDef, WriteContext,
} from '@/components/editors/widgets/fieldTypes'

const MM: WriteContext = { lengthUnit: 'mm' }

const field = <T extends { key: string }>(key: string): T => {
  const found = SURFACE_MARK_SCHEMA.fields.find((entry) => entry.key === key)
  if (found === undefined) throw new Error(`no field ${key}`)
  return found as unknown as T
}
const facesPick = (): PickFieldDef => field<PickFieldDef>('faces')
const detected = (): { key: string; value: (solved: unknown) => string | null } =>
  field<{ key: string; value: (solved: unknown) => string | null }>('_detected')
const markSelect = (): SelectFieldDef => field<SelectFieldDef>('_mark_size')
const markDiameter = (): NumberFieldDef => field<NumberFieldDef>('_mark_diameter')
const markPitch = (): NumberFieldDef => field<NumberFieldDef>('_mark_pitch')
const markName = (): TextFieldDef => field<TextFieldDef>('_mark_name')
const markType = (): SelectFieldDef => field<SelectFieldDef>('_mark_type')
const knurlPattern = (): SelectFieldDef => field<SelectFieldDef>('_knurl_pattern')
const knurlPitch = (): NumberFieldDef => field<NumberFieldDef>('_knurl_pitch')
const knurlOwnName = (): CheckboxFieldDef => field<CheckboxFieldDef>('_knurl_own_name')
const knurlName = (): TextFieldDef => field<TextFieldDef>('_knurl_name')
const fullLength = (): CheckboxFieldDef => field<CheckboxFieldDef>('full_length')
const lengthField = (): NumberFieldDef => field<NumberFieldDef>('length')
const reverseField = (): CheckboxFieldDef => field<CheckboxFieldDef>('reverse')

describe('the surface mark schema', () => {
  it('normalizes the mark and its draft numbers, defaulting to M6x1', () => {
    const defaults = SURFACE_MARK_SCHEMA.normalize!({ faces: '?f1' })
    expect(defaults.faces).toEqual(['?f1'])
    expect(defaults.mark).toEqual({ type: 'thread', nominal: 6, pitch: 1 })
    expect(defaults._mark_diameter).toBe(6)
    expect(defaults._mark_pitch).toBe(1)
    expect(defaults._mark_name).toBe('')

    const stored = SURFACE_MARK_SCHEMA.normalize!({
      faces: ['?f1', '?f2'],
      full_length: false,
      length: 5,
      reverse: true,
      mark: { type: 'thread', nominal: 10, pitch: 1.5, name: 'G 1/4' },
    })
    expect(stored._mark_diameter).toBe(10)
    expect(stored._mark_pitch).toBe(1.5)
    expect(stored._mark_name).toBe('G 1/4')
    expect(stored.full_length).toBe(false)
    expect(stored.length).toBe(5)
    expect(stored.reverse).toBe(true)
  })

  it('picks cylinder faces only', () => {
    const pick = facesPick()
    expect(pick.validatePick!('?@u|u1:cylinderface')).toBeNull()
    expect(pick.validatePick!('?@u|u1:flatface')).toBe('a surface mark sits on cylinder faces only')
    expect(pick.validatePick!('?@u|u1:coneface')).toBe('a surface mark sits on cylinder faces only')
    expect(pick.validatePick!('?@u|u1:sphereface')).toBe('a surface mark sits on cylinder faces only')
    expect(pick.validatePick!('?@u|u1:torusface')).toBe('a surface mark sits on cylinder faces only')
    expect(pick.validatePick!('?@u|u1:face')).toBe('a surface mark sits on cylinder faces only')
  })

  it('reads the detected side and diameter from the solve', () => {
    const value = detected().value
    expect(value(null)).toBeNull()
    expect(value({})).toBeNull()
    expect(value({ surface_mark: { faces: [] } })).toBeNull()
    expect(value({
      surface_mark: {
        faces: [
          { external: true, diameter: 10 },
          { external: false, diameter: 5.0004 },
        ],
      },
    })).toBe('Shaft, 10 mm; Bore, 5 mm')
  })

  it('lists every table size with its drill and the own-size and own-name entries', () => {
    const select = markSelect()
    expect(select.options.find((o) => o.value === 'M10x1.5')!.label).toBe('M10x1.5 (drill 8.5)')
    expect(select.options.some((o) => o.value === 'M24x3')).toBe(true)
    expect(select.options.some((o) => o.value === '1/4-20 UNC')).toBe(true)
    expect(select.options.at(-1)).toEqual({ value: 'own_name', label: 'Own name' })
  })

  it('writes the tagged mark and never a diameter', () => {
    const select = markSelect()
    const current = { mark: { type: 'thread', nominal: 7, pitch: 1 } }
    expect(select.valueFrom!({ mark: { type: 'thread', nominal: 10, pitch: 1.5 } })).toBe('M10x1.5')
    expect(select.valueFrom!({ mark: { type: 'thread', nominal: 7, pitch: 1 } })).toBe('own_size')
    expect(select.valueFrom!({ mark: { type: 'thread', nominal: 7, pitch: 1, name: 'G 1/4' } })).toBe('own_name')
    expect(select.getMutation!('M10x1.5', current, MM)).toEqual([{
      field: 'mark',
      value: { type: 'thread', nominal: 10, pitch: 1.5 },
    }])
    expect(select.getMutation!('1/4-20 UNC', current, MM)).toEqual([{
      field: 'mark',
      value: { type: 'thread', nominal: 6.35, pitch: 1.27, name: '1/4-20 UNC' },
    }])
    expect(select.getMutation!('own_name', current, MM)).toEqual({
      field: 'mark',
      value: { type: 'thread', nominal: 7, pitch: 1, name: 'M7x1' },
    })
    expect(select.getMutation!('own_size', { mark: { type: 'thread', nominal: 7, pitch: 1, name: 'G 1/4' } }, MM))
      .toEqual({ field: 'mark', value: { type: 'thread', nominal: 7, pitch: 1 } })
  })

  it('shows own size when named table numbers carry no name, and Own name only for a custom name', () => {
    const select = markSelect()
    const unc = { mark: { type: 'thread', nominal: 6.35, pitch: 1.27, name: '1/4-20 UNC' } }
    const bareUnc = { mark: { type: 'thread', nominal: 6.35, pitch: 1.27 } }
    expect(select.valueFrom!(unc)).toBe('1/4-20 UNC')
    expect(select.valueFrom!(bareUnc)).toBe('own_size')
    expect(select.valueFrom!({ mark: { type: 'thread', nominal: 10, pitch: 1.5, name: 'M10x1.5' } })).toBe('own_name')
    expect(select.getMutation!('own_size', unc, MM))
      .toEqual({ field: 'mark', value: { type: 'thread', nominal: 6.35, pitch: 1.27 } })
    expect(select.valueFrom!({ mark: (select.getMutation!('own_size', unc, MM) as { value: unknown }).value }))
      .toBe('own_size')
    expect(markName().showWhen!(unc)).toBe(false)
    expect(markName().showWhen!(bareUnc)).toBe(false)
    expect(markName().showWhen!({ mark: { type: 'thread', nominal: 7, pitch: 1, name: 'G 1/4' } })).toBe(true)
    expect(markName().showWhen!({ mark: { type: 'thread', nominal: 6, pitch: 1, name: 'M6x1' } })).toBe(true)
    // Emptying the UNC name leaves an unnamed 1/4-20 size, not the list entry.
    const emptied = markName().getMutation!('', unc, MM) as { value: { type: string; nominal: number; pitch: number } }
    expect(emptied.value).toEqual({ type: 'thread', nominal: 6.35, pitch: 1.27 })
    expect(select.valueFrom!({ mark: emptied.value })).toBe('own_size')
    expect(markName().showWhen!({ mark: emptied.value })).toBe(false)
    // Selecting Own name from a metric table size keeps the current text as an own name.
    const named = select.getMutation!('own_name', { mark: { type: 'thread', nominal: 6, pitch: 1 } }, MM) as {
      value: { type: string; nominal: number; pitch: number; name: string }
    }
    expect(named.value).toEqual({ type: 'thread', nominal: 6, pitch: 1, name: 'M6x1' })
    expect(select.valueFrom!({ mark: named.value })).toBe('own_name')
    expect(markName().showWhen!({ mark: named.value })).toBe(true)
  })

  it('edits the numbers, drops a list name and keeps a typed one', () => {
    const unc = { mark: { type: 'thread', nominal: 6.35, pitch: 1.27, name: '1/4-20 UNC' } }
    const typed = { mark: { type: 'thread', nominal: 7, pitch: 1, name: 'G 1/4' } }
    expect(markDiameter().getMutation!(7, unc, MM))
      .toEqual({ field: 'mark', value: { type: 'thread', nominal: 7, pitch: 1.27 } })
    expect(markPitch().getMutation!(2, typed, MM))
      .toEqual({ field: 'mark', value: { type: 'thread', nominal: 7, pitch: 2, name: 'G 1/4' } })
    expect(markDiameter().validateWith!(7, { _mark_pitch: 1 })).toBeNull()
    expect(markDiameter().validateWith!(1, { _mark_pitch: 1 })).toBe('must be larger than the pitch')
  })

  it('shows the name only for an own name, and empties it when cleared', () => {
    const name = markName()
    expect(name.showWhen!({ mark: { type: 'thread', nominal: 7, pitch: 1 } })).toBe(false)
    expect(name.showWhen!({ mark: { type: 'thread', nominal: 7, pitch: 1, name: 'G 1/4' } })).toBe(true)
    expect(name.showWhen!({ mark: { type: 'thread', nominal: 6.35, pitch: 1.27, name: '1/4-20 UNC' } })).toBe(false)
    expect(name.getMutation!('  G 1/4 ', { mark: { type: 'thread', nominal: 7, pitch: 1 } }, MM))
      .toEqual({ field: 'mark', value: { type: 'thread', nominal: 7, pitch: 1, name: 'G 1/4' } })
    expect(name.getMutation!('', { mark: { type: 'thread', nominal: 7, pitch: 1, name: 'G 1/4' } }, MM))
      .toEqual({ field: 'mark', value: { type: 'thread', nominal: 7, pitch: 1 } })
  })

  it('proposes the solved size for the first picked face', () => {
    const rule = SURFACE_MARK_SCHEMA.proposeOnFirstPick!
    expect(rule.pickKey).toBe('faces')
    expect(rule.mutation('sm1', {}, { surface_mark: { faces: [{ proposed: { nominal: 10, pitch: 1.5 } }] } }))
      .toEqual({
        type: 'set_surface_mark_field',
        featureId: 'sm1',
        field: 'mark',
        value: { type: 'thread', nominal: 10, pitch: 1.5 },
      })
    expect(rule.mutation('sm1', {}, {
      surface_mark: { faces: [{ proposed: { nominal: 6.35, pitch: 1.27, name: '1/4-20 UNC' } }] },
    })).toEqual({
      type: 'set_surface_mark_field',
      featureId: 'sm1',
      field: 'mark',
      value: { type: 'thread', nominal: 6.35, pitch: 1.27, name: '1/4-20 UNC' },
    })
    expect(rule.mutation('sm1', {}, null)).toBeNull()
    expect(rule.mutation('sm1', {}, { surface_mark: { faces: [] } })).toBeNull()
  })

  it('normalizes a knurl mark and shows only its pattern, pitch and name controls', () => {
    const stored = SURFACE_MARK_SCHEMA.normalize!({
      faces: ['?f1'],
      mark: { type: 'knurl', pattern: 'diagonal_left', pitch: 1.2, name: 'Cross 16' },
    })
    expect(stored.mark).toEqual({ type: 'knurl', pattern: 'diagonal_left', pitch: 1.2, name: 'Cross 16' })
    expect(stored._mark_type).toBe('knurl')
    expect(stored._knurl_pattern).toBe('diagonal_left')
    expect(stored._knurl_pitch).toBe(1.2)
    expect(stored._knurl_name).toBe('Cross 16')
    const knurl = { mark: { type: 'knurl', pattern: 'diamond', pitch: 0.8 } }
    const named = { mark: { type: 'knurl', pattern: 'diagonal_left', pitch: 1.2, name: 'Cross 16' } }
    expect(markType().valueFrom!(knurl)).toBe('knurl')
    expect(markType().valueFrom!({ mark: { type: 'thread', nominal: 6, pitch: 1 } })).toBe('thread')
    expect(markDiameter().showWhen!(knurl)).toBe(false)
    expect(markPitch().showWhen!(knurl)).toBe(false)
    expect(knurlPattern().showWhen!(knurl)).toBe(true)
    expect(knurlPitch().showWhen!(knurl)).toBe(true)
    expect(knurlOwnName().showWhen!(knurl)).toBe(true)
    expect(knurlName().showWhen!(knurl)).toBe(false)
    expect(knurlName().showWhen!(named)).toBe(true)
    expect(knurlOwnName().isChecked!(knurl)).toBe(false)
    expect(knurlOwnName().isChecked!(named)).toBe(true)
    expect(knurlOwnName().getMutation!(true, knurl, MM)).toEqual({
      field: 'mark',
      value: { type: 'knurl', pattern: 'diamond', pitch: 0.8, name: 'DIN 82 RGE 0.8' },
    })
    expect(knurlOwnName().getMutation!(false, named, MM)).toEqual({
      field: 'mark',
      value: { type: 'knurl', pattern: 'diagonal_left', pitch: 1.2 },
    })
    expect(knurlName().placeholder).toBe('Knurl name')
    expect(knurlPattern().options.map(option => option.value)).toEqual([
      'straight', 'diagonal_left', 'diagonal_right', 'diamond',
    ])
    expect(knurlPattern().options.map(option => option.label)).toEqual([
      'Straight', 'Diagonal left', 'Diagonal right', 'Diamond',
    ])
    expect(knurlPitch().suggestions).toEqual([0.5, 0.6, 0.8, 1, 1.2, 1.6])
    expect(knurlPitch().validate!(0)).not.toBeNull()
    expect(knurlPitch().validate!(0.8)).toBeNull()
  })

  it('switches the mark between thread and knurl and edits the knurl fields', () => {
    expect(markType().options.map(option => option.label)).toEqual(['Thread', 'Knurl'])
    expect(markType().getMutation!('knurl', { mark: { type: 'thread', nominal: 6, pitch: 1 } }, MM)).toEqual({
      field: 'mark',
      value: { type: 'knurl', pattern: 'diamond', pitch: 0.8 },
    })
    expect(markType().getMutation!('thread', { mark: { type: 'knurl', pattern: 'straight', pitch: 0.6 } }, MM)).toEqual({
      field: 'mark',
      value: { type: 'thread', nominal: 6, pitch: 1 },
    })
    const current = { mark: { type: 'knurl', pattern: 'diamond', pitch: 0.8 } }
    expect(knurlPattern().getMutation!('straight', current, MM)).toEqual({
      field: 'mark',
      value: { type: 'knurl', pattern: 'straight', pitch: 0.8 },
    })
    expect(knurlPitch().getMutation!(1.6, current, MM)).toEqual({
      field: 'mark',
      value: { type: 'knurl', pattern: 'diamond', pitch: 1.6 },
    })
    expect(knurlName().getMutation!('  Rolled  ', current, MM)).toEqual({
      field: 'mark',
      value: { type: 'knurl', pattern: 'diamond', pitch: 0.8, name: 'Rolled' },
    })
    expect(knurlName().getMutation!('', { mark: { type: 'knurl', pattern: 'diamond', pitch: 0.8, name: 'Rolled' } }, MM)).toEqual({
      field: 'mark',
      value: { type: 'knurl', pattern: 'diamond', pitch: 0.8 },
    })
    // A knurl never proposes a thread size for its face.
    expect(SURFACE_MARK_SCHEMA.proposeOnFirstPick!.mutation(
      'sm1', current, { surface_mark: { faces: [{ proposed: { nominal: 10, pitch: 1.5 } }] } },
    )).toBeNull()
  })

  it('writes the full-length switch and shows the length and reverse controls only when off', () => {
    const full = fullLength()
    expect(full.isChecked!({})).toBe(true)
    expect(full.isChecked!({ full_length: true })).toBe(true)
    expect(full.isChecked!({ full_length: false })).toBe(false)
    expect(full.getMutation!(false, {}, MM)).toEqual({ field: 'full_length', value: false })
    expect(full.getMutation!(true, {}, MM)).toEqual({ field: 'full_length', value: true })
    expect(lengthField().showWhen!({ full_length: false })).toBe(true)
    expect(lengthField().showWhen!({ full_length: true })).toBe(false)
    expect(lengthField().showWhen!({})).toBe(false)
    expect(reverseField().showWhen!({ full_length: false })).toBe(true)
    expect(reverseField().showWhen!({})).toBe(false)
  })
})
