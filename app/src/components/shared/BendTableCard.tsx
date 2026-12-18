import { useState } from 'react'
import type { LengthUnit } from '@/types/cad'
import type { SheetResult } from '@/kernel/sheet/sheetState'
import { LENGTH_UNIT_LABEL } from '@/utils/lengthUnit'
import { bendTableRows, bendTableTsv, flatArea, flatSize } from '@/components/shared/bendTable'
import { CardHeader } from '@/components/shared/CardHeader'
import { StatusMessage } from '@/components/shared/StatusMessage'
import { getFeatureIcon } from '@/components/layout/featureIcons'
import '@/components/layout/Glass.css'

/**
 * The sheet card: the tracked sheet's model facts and flat pattern in one card
 * beside the editor. One key/value list carries the panel and bend counts,
 * thickness, K-factor, flat size and area; the bend table follows at the same
 * type scale, in its own horizontal scroller so only the table scrolls
 * sideways. The flat refusal is the card's one warning line. Pure data in, a
 * card out; the copy button hands the same rows to the clipboard as TSV.
 */
export function BendTableCard({
  sheet, lengthUnit = 'mm', refusal,
}: {
  sheet: SheetResult
  lengthUnit?: LengthUnit
  // Why the flat view could not be built for this body. It stays folded, and
  // the reason is the card's one warning line at the top of its body.
  refusal?: string
}) {
  const [copied, setCopied] = useState(false)
  const rows = bendTableRows(sheet)
  const unit = LENGTH_UNIT_LABEL[lengthUnit]
  const model = sheet.model
  const thickness = model?.thickness ?? sheet.seed.thickness
  const kFactor = model?.k_factor ?? sheet.seed.k
  const copy = (): void => {
    const text = bendTableTsv(sheet, lengthUnit)
    void navigator.clipboard?.writeText(text)
    setCopied(true)
  }
  return (
    <section className="glass-panel feature-bend-table-panel" aria-label="Sheet">
      <CardHeader
        icon={getFeatureIcon('sheet_metal_start')}
        title="Sheet"
        titleClassName="sheet-card-title"
        actions={(
          <button
            type="button"
            className="feature-neutral-btn feature-neutral-btn--text"
            title="Copy as TSV"
            onClick={copy}
          >
            {copied ? 'Copied' : 'Copy table'}
          </button>
        )}
      />
      <div className="feature-bend-table-body">
        {refusal !== undefined && (
          <StatusMessage mark={{ level: 'warning', message: `Flat view: ${refusal}` }} />
        )}
        <dl className="feature-sheet-facts">
          {model === null ? (
            <div><dt>Flat</dt><dd>not requested yet</dd></div>
          ) : (
            <>
              <div><dt>Panels</dt><dd>{model.panels.length}</dd></div>
              <div><dt>Bends</dt><dd>{model.bends.length}</dd></div>
            </>
          )}
          <div>
            <dt>Thickness</dt>
            <dd>
              {thickness === null
                ? 'deduced'
                : `${thickness.toFixed(2)} ${LENGTH_UNIT_LABEL[lengthUnit]}`}
            </dd>
          </div>
          <div><dt>K-factor</dt><dd>{kFactor.toFixed(2)}</dd></div>
          {model !== null && (
            <>
              <div><dt>Flat size</dt><dd>{flatSize(sheet, lengthUnit)}</dd></div>
              <div><dt>Flat area</dt><dd>{flatArea(sheet, lengthUnit)}</dd></div>
            </>
          )}
        </dl>
        <div className="feature-bend-table-scroll">
          <table className="feature-bend-table-grid">
            <thead>
              <tr>
                <th scope="col">Bend</th>
                <th scope="col">Angle</th>
                <th scope="col" title="Inner radius">R ({unit})</th>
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
        </div>
      </div>
    </section>
  )
}
