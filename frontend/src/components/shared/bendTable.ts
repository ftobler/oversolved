// The bend table as plain data: rows, the flat size and area, and the TSV the
// copy button hands over. Kept apart from the card so the table is tested
// without a component and the file's only export is the component.

import type { LengthUnit } from '@/types/cad'
import type { SheetResult } from '@/kernel/sheet/sheetState'
import type { BendTableRow } from '@/kernel/sheet/sheetTypes'
import { LENGTH_UNIT_LABEL } from '@/utils/lengthUnit'

/** Two decimals of the document's unit, a dash where the schedule has no value
 *  (a hem's setback). */
export const bendNumber = (value: number | null): string => (value === null ? '-' : value.toFixed(2))

export interface BendTableRowView {
  type: 'bend' | 'form'
  label: string
  angle: string
  radius: string
  direction: string
  k: string
  ba: string
  bd: string
  ossb: string
}

export function bendTableRows(sheet: SheetResult): BendTableRowView[] {
  if (sheet.flat === null) return []
  const rows: BendTableRowView[] = sheet.flat.bend_table.map((row: BendTableRow, index) => ({
    type: 'bend',
    label: `Bend ${index + 1}`,
    angle: `${row.angle_deg.toFixed(1)}°`,
    radius: bendNumber(row.inner_radius),
    direction: row.direction === 'up' ? 'Up' : 'Down',
    k: row.k.toFixed(2),
    ba: bendNumber(row.ba),
    bd: bendNumber(row.bend_deduction),
    ossb: bendNumber(row.outer_setback),
  }))
  sheet.flat.forms.forEach((form, index) => {
    const kind = sheet.model?.forms[form.form]?.kind
    rows.push({
      type: 'form',
      label: `Form ${index + 1}`,
      angle: '-',
      radius: '-',
      direction: kind === 'lanced' ? 'Lanced' : 'Closed',
      k: '-',
      ba: '-',
      bd: '-',
      ossb: '-',
    })
  })
  return rows
}

export function flatSize(sheet: SheetResult, lengthUnit: LengthUnit): string {
  if (sheet.flat === null) return 'not recognized yet'
  const unit = LENGTH_UNIT_LABEL[lengthUnit]
  const width = sheet.flat.bbox[1][0] - sheet.flat.bbox[0][0]
  const height = sheet.flat.bbox[1][1] - sheet.flat.bbox[0][1]
  return `${width.toFixed(2)} x ${height.toFixed(2)} ${unit}`
}

export function flatArea(sheet: SheetResult, lengthUnit: LengthUnit): string {
  if (sheet.flat === null) return '-'
  return `${sheet.flat.area.toFixed(2)} ${LENGTH_UNIT_LABEL[lengthUnit]}²`
}

/** The clipboard text: one header and one line per row, tab separated, so a
 *  shop can paste the schedule straight into a spreadsheet. */
export function bendTableTsv(sheet: SheetResult, lengthUnit: LengthUnit = 'mm'): string {
  const unit = LENGTH_UNIT_LABEL[lengthUnit]
  const header = ['Type', 'Angle', `Inner radius (${unit})`, 'Direction', 'K',
    `BA (${unit})`, `BD (${unit})`, `OSSB (${unit})`].join('\t')
  const lines = bendTableRows(sheet).map((row) => [
    row.label, row.angle, row.radius, row.direction, row.k, row.ba, row.bd, row.ossb,
  ].join('\t'))
  return [header, ...lines].join('\n')
}
