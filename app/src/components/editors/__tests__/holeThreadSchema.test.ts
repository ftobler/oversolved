// The hole editor's cosmetic-thread controls: the checkbox writes (and clears)
// the whole spec, the shared size controls edit its numbers and optional name,
// and picking a table entry also sets the bore to its tap drill.
import { describe, it, expect } from 'vitest'
import { HOLE_SCHEMA } from '@/components/editors/featureEditorSchemas'
import type {
  CheckboxFieldDef, FieldWrite, NumberFieldDef, SelectFieldDef, TextFieldDef, WriteContext,
} from '@/components/editors/widgets/fieldTypes'

const MM: WriteContext = { lengthUnit: 'mm' }

const field = <T extends { key: string }>(key: string): T => {
  const found = HOLE_SCHEMA.fields.find((entry) => entry.key === key)
  if (found === undefined) throw new Error(`no field ${key}`)
  return found as unknown as T
}
const threadCheckbox = (): CheckboxFieldDef => field<CheckboxFieldDef>('_threaded')
const threadSelect = (): SelectFieldDef => field<SelectFieldDef>('_thread_size')
const threadDiameter = (): NumberFieldDef => field<NumberFieldDef>('_thread_diameter')
const threadPitch = (): NumberFieldDef => field<NumberFieldDef>('_thread_pitch')
const threadName = (): TextFieldDef => field<TextFieldDef>('_thread_name')

describe('the hole schema thread controls', () => {
  it('checks the box from the stored spec, never from its own key', () => {
    const box = threadCheckbox()
    expect(box.isChecked!({ thread: { nominal: 6, pitch: 1 } })).toBe(true)
    expect(box.isChecked!({})).toBe(false)
    expect(box.isChecked!({ _threaded: true })).toBe(false)
  })

  it('writes the table spec and its tap drill when checked, and clears only the spec when not', () => {
    const box = threadCheckbox()
    expect(box.getMutation!(true, { diameter: 6.8 }, MM)).toEqual([
      { field: 'thread', value: { nominal: 8, pitch: 1.25 } },
      { field: 'diameter', value: 6.8 },
    ])
    expect(box.getMutation!(false, { diameter: 6.8 }, MM)).toEqual({ field: 'thread', value: null })
  })

  it.each([
    { diameter: 5, thread: 'M6x1' },
    { diameter: 6, thread: 'M6x1' },
    { diameter: 10, thread: 'M10x1.5' },
    { diameter: 100, thread: 'M24x3' },
    { diameter: 'drill * 2', thread: 'M6x1' },
    { diameter: undefined, thread: 'M10x1.5' },
    { diameter: 'nothing', thread: 'M2x0.4' },
  ])('offers $thread for a bore of $diameter', ({ diameter, thread }) => {
    const [spec] = threadCheckbox().getMutation!(true, { diameter }, { ...MM, variables: { drill: 2.5 } }) as FieldWrite[]
    expect(spec.value).toMatchObject({ nominal: Number(thread.slice(1).split('x')[0]) })
  })

  it('reads and writes the diameter in the document unit', () => {
    const inch: WriteContext = { lengthUnit: 'inch' }
    const [thread, bore] = threadCheckbox().getMutation!(true, { diameter: 5 / 25.4 }, inch) as FieldWrite[]
    expect(thread.value).toMatchObject({ nominal: 6, pitch: 1 })
    expect(bore.value).toBeCloseTo(5 / 25.4, 12)
    const [quarter] = threadCheckbox().getMutation!(true, { diameter: 0.25 }, inch) as FieldWrite[]
    expect(quarter.value).toMatchObject({ nominal: 6.35, name: '1/4-20 UNC' })
  })

  it('offers every table size, labels it with its drill, and ends with Own size and Own name', () => {
    const select = threadSelect()
    expect(select.options.map((o) => o.value)).toContain('M6x1')
    expect(select.options.find((o) => o.value === 'M6x1')!.label).toBe('M6x1 (drill 5)')
    expect(select.options.map((o) => o.value)).toContain('own_size')
    expect(select.options.at(-1)).toEqual({ value: 'own_name', label: 'Own name' })
  })

  it('shows the stored size and writes the selected entry with its drill', () => {
    const select = threadSelect()
    expect(select.valueFrom!({ thread: { nominal: 10, pitch: 1.5 } })).toBe('M10x1.5')
    expect(select.valueFrom!({ thread: { nominal: 7, pitch: 1 } })).toBe('own_size')
    expect(select.valueFrom!({ thread: { nominal: 7, pitch: 1, name: 'G 1/4' } })).toBe('own_name')
    expect(select.valueFrom!({ thread: { nominal: 6.35, pitch: 1.27, name: '1/4-20 UNC' } })).toBe('1/4-20 UNC')
    expect(select.getMutation!('M6x1', { diameter: 6, thread: { nominal: 6, pitch: 1 } }, MM)).toEqual([
      { field: 'thread', value: { nominal: 6, pitch: 1 } },
      { field: 'diameter', value: 5 },
    ])
  })

  it('edits the thread numbers, dropping a list name and keeping a typed one', () => {
    const dia = threadDiameter()
    const pitch = threadPitch()
    expect(dia.getMutation!(7, { thread: { nominal: 6.35, pitch: 1.27, name: '1/4-20 UNC' } }, MM))
      .toEqual({ field: 'thread', value: { nominal: 7, pitch: 1.27 } })
    expect(pitch.getMutation!(2, { thread: { nominal: 7, pitch: 1, name: 'G 1/4' } }, MM))
      .toEqual({ field: 'thread', value: { nominal: 7, pitch: 2, name: 'G 1/4' } })
  })

  it('shows the name only for an own name, and removes it when emptied', () => {
    const name = threadName()
    expect(name.showWhen!({ thread: { nominal: 7, pitch: 1 } })).toBe(false)
    expect(name.showWhen!({ thread: { nominal: 6.35, pitch: 1.27, name: '1/4-20 UNC' } })).toBe(false)
    expect(name.showWhen!({ thread: { nominal: 7, pitch: 1, name: 'G 1/4' } })).toBe(true)
    expect(name.getMutation!('', { thread: { nominal: 7, pitch: 1, name: 'G 1/4' } }, MM))
      .toEqual({ field: 'thread', value: { nominal: 7, pitch: 1 } })
    expect(name.getMutation!('G 1/4', { thread: { nominal: 7, pitch: 1 } }, MM))
      .toEqual({ field: 'thread', value: { nominal: 7, pitch: 1, name: 'G 1/4' } })
  })

  it('shows own size for named table numbers without a name, and never snaps back to UNC', () => {
    const select = threadSelect()
    const unc = { thread: { nominal: 6.35, pitch: 1.27, name: '1/4-20 UNC' } }
    const bare = { thread: { nominal: 6.35, pitch: 1.27 } }
    expect(select.valueFrom!(unc)).toBe('1/4-20 UNC')
    expect(select.valueFrom!(bare)).toBe('own_size')
    expect(select.valueFrom!({ thread: { nominal: 10, pitch: 1.5, name: 'M10x1.5' } })).toBe('own_name')
    const ownSize = select.getMutation!('own_size', unc, MM) as { value: unknown }
    expect(ownSize).toEqual({ field: 'thread', value: { nominal: 6.35, pitch: 1.27 } })
    expect(select.valueFrom!({ thread: ownSize.value })).toBe('own_size')
    const emptied = threadName().getMutation!('', unc, MM) as { value: unknown }
    expect(emptied).toEqual({ field: 'thread', value: { nominal: 6.35, pitch: 1.27 } })
    expect(select.valueFrom!({ thread: emptied.value })).toBe('own_size')
    expect(threadName().showWhen!({ thread: emptied.value })).toBe(false)
  })

  it('offers Own name and Own size as selectable mutations', () => {
    const select = threadSelect()
    expect(select.getMutation!('own_name', { thread: { nominal: 7, pitch: 1 } }, MM))
      .toEqual({ field: 'thread', value: { nominal: 7, pitch: 1, name: 'M7x1' } })
    const named = select.getMutation!('own_name', { thread: { nominal: 6, pitch: 1 } }, MM) as { value: unknown }
    expect(named).toEqual({ field: 'thread', value: { nominal: 6, pitch: 1, name: 'M6x1' } })
    expect(select.valueFrom!({ thread: named.value })).toBe('own_name')
    expect(threadName().showWhen!({ thread: named.value })).toBe(true)
    expect(select.getMutation!('own_size', { thread: { nominal: 7, pitch: 1, name: 'G 1/4' } }, MM))
      .toEqual({ field: 'thread', value: { nominal: 7, pitch: 1 } })
  })
})
