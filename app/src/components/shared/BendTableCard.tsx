import { useState } from 'react'
import type { LengthUnit } from '@/types/cad'
import type { SheetResult } from '@/kernel/sheet/sheetState'
import { LENGTH_UNIT_LABEL } from '@/utils/lengthUnit'
import { bendTableRows, bendTableTsv, flatArea, flatSize } from '@/components/shared/bendTable'
import '@/components/layout/Glass.css'

/**
 * The bend table card: flat size and area first, then one row per bend (angle,
 * inner radius, up/down, K, BA, BD, OSSB) and one per form. Pure data in, a
 * table out; the copy button hands the same rows to the clipboard as TSV.
 */
export function BendTableCard({
  sheet, lengthUnit = 'mm',
}: {
  sheet: SheetResult
  lengthUnit?: LengthUnit
}) {
  const [copied, setCopied] = useState(false)
  const rows = bendTableRows(sheet)
  const unit = LENGTH_UNIT_LABEL[lengthUnit]
  const copy = (): void => {
    const text = bendTableTsv(sheet, lengthUnit)
    void navigator.clipboard?.writeText(text)
    setCopied(true)
  }
  return (
    <section className="feature-bend-table" aria-label="Bend table">
      <div className="feature-bend-table-head">
        <span className="feature-bend-table-title">Flat pattern</span>
        <button type="button" className="feature-bend-table-copy" onClick={copy}>
          {copied ? 'Copied' : 'Copy TSV'}
        </button>
      </div>
      <dl className="feature-sheet-summary-list">
        <div><dt>Size</dt><dd>{flatSize(sheet, lengthUnit)}</dd></div>
        <div><dt>Area</dt><dd>{flatArea(sheet, lengthUnit)}</dd></div>
      </dl>
      <table className="feature-bend-table-grid">
        <thead>
          <tr>
            <th scope="col">Bend</th>
            <th scope="col">Angle</th>
            <th scope="col">Radius ({unit})</th>
            <th scope="col">Up/down</th>
            <th scope="col">K</th>
            <th scope="col">BA</th>
            <th scope="col">BD</th>
            <th scope="col">OSSB</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} data-row-kind={row.type}>
              <th scope="row">{row.label}</th>
              <td>{row.angle}</td>
              <td>{row.radius}</td>
              <td>{row.direction}</td>
              <td>{row.k}</td>
              <td>{row.ba}</td>
              <td>{row.bd}</td>
              <td>{row.ossb}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
