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
  // An ended-final body has no model until a flat is asked for. The card still
  // names the seed it will recognize with, and says so, rather than showing a
  // blank section that reads like a failed build.
  const model = sheet.model
  const thickness = model?.thickness ?? sheet.seed.thickness
  return (
    <section className="feature-sheet-summary" aria-label="Sheet model summary">
      <div className="feature-sheet-summary-title">Sheet</div>
      <dl className="feature-sheet-summary-list">
        {model === null ? (
          <div>
            <dt>Flat</dt>
            <dd>not requested yet</dd>
          </div>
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
        <div><dt>K-factor</dt><dd>{(model?.k_factor ?? sheet.seed.k).toFixed(2)}</dd></div>
      </dl>
      {refusal !== undefined && (
        <div className="feature-sheet-flat-refusal" role="status">Flat view: {refusal}</div>
      )}
    </section>
  )
}
