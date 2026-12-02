import type { LengthUnit } from '@/types/cad'
import type { SheetResult } from '@/kernel/sheet/sheetState'
import { LENGTH_UNIT_LABEL } from '@/utils/lengthUnit'

/**
 * The sheet model summary the status card shows while the open feature backs a
 * tracked body: panel and bend counts, thickness and K. Pure data in, one
 * section out, so it is testable without the viewport or a solve.
 */
export function SheetSummarySection({
  sheet, lengthUnit = 'mm', refusal,
}: {
  sheet: SheetResult
  lengthUnit?: LengthUnit
  // Why the flat view could not be built for this body. It stays folded, and
  // the reason is the card's one line about it.
  refusal?: string
}) {
  const model = sheet.model
  return (
    <section className="feature-sheet-summary" aria-label="Sheet model summary">
      <div className="feature-sheet-summary-title">Sheet</div>
      <dl className="feature-sheet-summary-list">
        <div><dt>Panels</dt><dd>{model.panels.length}</dd></div>
        <div><dt>Bends</dt><dd>{model.bends.length}</dd></div>
        <div>
          <dt>Thickness</dt>
          <dd>{model.thickness.toFixed(2)} {LENGTH_UNIT_LABEL[lengthUnit]}</dd>
        </div>
        <div><dt>K-factor</dt><dd>{model.k_factor.toFixed(2)}</dd></div>
      </dl>
      {refusal !== undefined && (
        <div className="feature-sheet-flat-refusal" role="status">Flat view: {refusal}</div>
      )}
    </section>
  )
}
