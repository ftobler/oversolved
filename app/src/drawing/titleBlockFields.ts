// The authored title block fields in the order the strip reads. The Edit Sheet
// card shows them and Add Sheet copies them, both from this one list, so a new
// field cannot reach one and miss the other.
import type { TitleBlockField } from '@/types/generated/drawing'

export interface TitleBlockFieldSpec {
  field: TitleBlockField
  label: string
  // Says what to enter, never an example that could pass for a stored value.
  placeholder?: string
}

export const TITLE_BLOCK_FIELDS: readonly TitleBlockFieldSpec[] = [
  { field: 'title', label: 'Title' },
  { field: 'subtitle', label: 'Subtitle' },
  { field: 'material', label: 'Material' },
  { field: 'tolerances', label: 'Tolerances' },
  { field: 'surface_finish', label: 'Surface finish' },
  { field: 'number', label: 'Drawing number' },
  { field: 'drawn_by', label: 'Drawn', placeholder: 'Name, date' },
  { field: 'checked_by', label: 'Checked', placeholder: 'Name, date' },
  { field: 'approved_by', label: 'Approved', placeholder: 'Name, date' },
  { field: 'revision', label: 'Revision' },
]
