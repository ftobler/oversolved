// The `detail` switch on drawing run, measure and export replies, plus the
// handle store write every reply does. Pure data shaping: the engine and the
// projection host have already run. A drawing has no solved pose table, so the
// reduction is the step list and, under `changed`, the view rows.
//
// `full` is the default for one release, matching the assembly tools.

import type { DrawingDoc } from '@/types/generated/drawing'
import { stableJson } from '@/kernel/builderHash'
import type { DocHandleStore } from '@/drive/docHandleStore'
import { shapeSteps } from '@/drive/assemblyDetail'
import type {
  DrawingExportResult,
  DrawingMeasureResult,
  DrawingMeasureViewRow,
  DrawingRunResult,
  DrawingViewRow,
} from '@/drive/headlessDrawing'

export type DrawingDetail = 'summary' | 'changed' | 'full'
export const DEFAULT_DRAWING_DETAIL: DrawingDetail = 'full'

function viewJson(doc: DrawingDoc | null, id: string): string | null {
  const feature = doc?.features.find(row => row.id === id)
  return feature === undefined ? null : stableJson(feature)
}

/** Views whose authored feature is new or changed against the input document.
 *  A source part edit is not visible in the drawing document, so `changed` is a
 *  reply-size reduction, not a full diff of the projected geometry. */
function changedViews(
  inputDoc: DrawingDoc | null,
  outputDoc: DrawingDoc,
  views: readonly DrawingViewRow[],
  sourcesBound: boolean,
): DrawingViewRow[] {
  // A source part edit lives outside the drawing document, so a bound run has
  // no honest way to call a view unchanged. Keep every row.
  if (inputDoc === null || sourcesBound) return [...views]
  return views.filter(row => viewJson(inputDoc, row.view) !== viewJson(outputDoc, row.view))
}

function detailViews(
  views: readonly DrawingViewRow[],
  detail: DrawingDetail,
  inputDoc: DrawingDoc | null,
  outputDoc: DrawingDoc,
  sourcesBound: boolean,
): readonly DrawingViewRow[] {
  return detail === 'changed' ? changedViews(inputDoc, outputDoc, views, sourcesBound) : views
}

function drawingUnit(doc: DrawingDoc | null | undefined): { length_unit: 'mm' | 'inch' } {
  return { length_unit: doc?.length_unit ?? 'mm' }
}

export function drawingRunReply(
  result: DrawingRunResult,
  detail: DrawingDetail,
  returnDoc: boolean,
  documents: DocHandleStore,
  inputDoc: DrawingDoc | null,
): { ok: boolean; [key: string]: unknown } {
  documents.putDrawing(result.doc, result.docHash)
  return {
    ok: result.ok,
    kind: 'drawing',
    ...shapeSteps(result.steps, detail),
    docHash: result.docHash,
    features: result.features,
    views: detailViews(result.views, detail, inputDoc, result.doc, result.sourcesBound),
    summary: result.summary,
    ...drawingUnit(result.doc),
    ...(returnDoc && { doc: result.doc }),
  }
}

export function drawingMeasureReply(
  result: DrawingMeasureResult,
  documents: DocHandleStore,
): { ok: boolean; [key: string]: unknown } {
  documents.putDrawing(result.doc, result.docHash)
  return {
    ok: result.ok,
    kind: 'drawing',
    docHash: result.docHash,
    features: result.features,
    views: result.views as DrawingMeasureViewRow[],
    dimensions: result.dimensions,
    centre_marks: result.centre_marks,
    notes: result.notes,
    ...drawingUnit(result.doc),
  }
}

export function drawingExportReply(
  result: DrawingExportResult,
  documents: DocHandleStore,
): { ok: boolean; [key: string]: unknown } {
  documents.putDrawing(result.doc, result.docHash)
  return {
    ok: result.ok,
    kind: 'drawing',
    docHash: result.docHash,
    format: result.format,
    ...(result.sheet !== '' && { sheet: result.sheet }),
    features: result.features,
    views: result.views,
    ...drawingUnit(result.doc),
    // SVG and DXF are paper millimetres; a PDF page is points.
    file_unit: result.format === 'pdf' ? 'pt' : 'mm',
    ...(result.notes !== undefined && result.notes.length > 0 && { notes: result.notes }),
    ...(result.error !== undefined && { error: result.error }),
  }
}
