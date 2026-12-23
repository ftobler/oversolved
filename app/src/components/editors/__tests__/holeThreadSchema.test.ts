// The hole editor's cosmetic-thread controls: the checkbox writes (and clears)
// the whole spec, the select writes the table entry it names, and neither ever
// writes a field of its own into the document. Both set the diameter to the
// thread's tap drill, so a picked thread has a bore it can show on.
import { describe, it, expect } from 'vitest'
import { HOLE_SCHEMA } from '@/components/editors/featureEditorSchemas'
import type {
  CheckboxFieldDef, FieldWrite, SelectFieldDef, WriteContext,
} from '@/components/editors/widgets/fieldTypes'

const MM: WriteContext = { lengthUnit: 'mm' }

const threadCheckbox = (): CheckboxFieldDef => {
  const field = HOLE_SCHEMA.fields.find((f) => f.type === 'checkbox' && f.key === '_threaded')
  if (!field || field.type !== 'checkbox') throw new Error('no thread checkbox')
  return field
}

const threadSelect = (): SelectFieldDef => {
  const field = HOLE_SCHEMA.fields.find((f) => f.type === 'select' && f.key === '_thread_designation')
  if (!field || field.type !== 'select') throw new Error('no thread designation select')
  return field
}

describe('the hole schema thread controls', () => {
  it('checks the box from the stored spec, never from its own key', () => {
    const box = threadCheckbox()
    expect(box.isChecked!({ thread: { designation: 'M6x1', nominal: 6, pitch: 1 } })).toBe(true)
    expect(box.isChecked!({})).toBe(false)
    expect(box.isChecked!({ _threaded: true })).toBe(false)
  })

  it('writes the table spec and its tap drill when checked, and clears only the spec when not', () => {
    const box = threadCheckbox()
    expect(box.getMutation!(true, { diameter: 6.8 }, MM)).toEqual([
      { field: 'thread', value: { designation: 'M8x1.25', nominal: 8, pitch: 1.25 } },
      { field: 'diameter', value: 6.8 },
    ])
    expect(box.getMutation!(false, { diameter: 6.8 }, MM)).toEqual({ field: 'thread', value: null })
  })

  it.each([
    // A tap drill wins over the same number as a nominal: 5 is M6's drill and M5.
    { diameter: 5, designation: 'M6x1' },
    { diameter: 6, designation: 'M6x1' },
    { diameter: 10, designation: 'M10x1.5' },
    { diameter: 100, designation: 'M12x1.75' },
    { diameter: 'drill * 2', designation: 'M6x1' },
    // The schema's own default when the hole stores none.
    { diameter: undefined, designation: 'M10x1.5' },
    // An expression that does not evaluate names no size.
    { diameter: 'nothing', designation: 'M2x0.4' },
  ])('offers $designation for a bore of $diameter', ({ diameter, designation }) => {
    const [thread] = threadCheckbox().getMutation!(true, { diameter }, { ...MM, variables: { drill: 2.5 } }) as FieldWrite[]
    expect(thread.value).toMatchObject({ designation })
  })

  it('reads and writes the diameter in the document unit', () => {
    const inch: WriteContext = { lengthUnit: 'inch' }
    const [thread, bore] = threadCheckbox().getMutation!(true, { diameter: 5 / 25.4 }, inch) as FieldWrite[]
    expect(thread.value).toMatchObject({ designation: 'M6x1', nominal: 6 })
    expect(bore.value).toBeCloseTo(5 / 25.4, 12)
    const [quarter] = threadCheckbox().getMutation!(true, { diameter: 0.25 }, inch) as FieldWrite[]
    expect(quarter.value).toMatchObject({ designation: '1/4-20 UNC' })
  })

  it('offers every table designation, labelled with its drill', () => {
    const select = threadSelect()
    expect(select.options.map((o) => o.value)).toContain('M6x1')
    expect(select.options.find((o) => o.value === 'M6x1')!.label).toBe('M6x1 (drill 5)')
  })

  it('shows the stored designation and writes the selected one', () => {
    const select = threadSelect()
    expect(select.valueFrom!({ thread: { designation: 'M10x1.5', nominal: 10, pitch: 1.5 } })).toBe('M10x1.5')
    expect(select.valueFrom!({})).toBe('M2x0.4')
    // M6 on a 6 mm hole: the bore follows, or the thread would lie on it.
    expect(select.getMutation!('M6x1', { diameter: 6 }, MM)).toEqual([
      { field: 'thread', value: { designation: 'M6x1', nominal: 6, pitch: 1 } },
      { field: 'diameter', value: 5 },
    ])
  })
})
