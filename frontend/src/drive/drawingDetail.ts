// The `detail` switch on drawing run, measure and export replies, plus the
// handle store write every reply does. Pure data shaping: the engine and the
// projection host have already run. A drawing has no solved pose table, so the
// reduction is the step list and, under `changed`, the view rows.
//
// `full` is the default for one release, matching the assembly tools.

import type { DrawingDoc } from '@/types/generated/drawing'
import type { DocHandleStore } from '@/drive/docHandleStore'
import type {
  DrawingExportResult,
  DrawingFeatureRow,
  DrawingMeasureResult,
  DrawingMeasureViewRow,
  DrawingRunResult,
  DrawingStepOutcome,
  DrawingViewRow,
} from '@/drive/headlessDrawing'

export const DRAWING_DETAILS = ['summary', 'changed', 'full'] as const
export type DrawingDetail = typeof DRAWING_DETAILS[number]
export const DEFAULT_DRAWING_DETAIL: DrawingDetail = 'full'

function shapeSteps(
  steps: readonly DrawingStepOutcome[],
  detail: DrawingDetail,
): { steps: readonly DrawingStepOutcome[] } | { stepsAccepted: number; steps?: DrawingStepOutcome[] } {
  if (detail === 'full') return { steps }
  const accepted = steps.filter(step => step.ok).length
  const kept = steps.filter(step => !step.ok)
  return { stepsAccepted: accepted, ...(kept.length > 0 && { steps: kept }) }
}

function viewJson(doc: DrawingDoc | null, id: string): string | null {
  const feature = doc?.features.find(row => row.id === id)
  return feature === undefined ? null : JSON.stringify(feature)
}

/** Views whose authored feature is new or changed against the input document.
 *  A source part edit is not visible in the drawing document, so `changed` is a
 *  reply-size reduction, not a full diff of the projected geometry. */
function changedViews(
  inputDoc: DrawingDoc | null,
  outputDoc: DrawingDoc,
  views: readonly DrawingViewRow[],
): DrawingViewRow[] {
  if (inputDoc === null) return [...views]
  return views.filter(row => viewJson(inputDoc, row.view) !== viewJson(outputDoc, row.view))
}

function detailViews(
  views: readonly DrawingViewRow[],
  detail: DrawingDetail,
  inputDoc: DrawingDoc | null,
  outputDoc: DrawingDoc,
): readonly DrawingViewRow[] {
  return detail === 'changed' ? changedViews(inputDoc, outputDoc, views) : views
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
    views: detailViews(result.views, detail, inputDoc, result.doc),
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
    sheet: result.sheet,
    features: result.features,
    views: result.views,
    ...drawingUnit(result.doc),
    file_unit: 'mm',
    ...(result.error !== undefined && { error: result.error }),
  }
}

export type { DrawingFeatureRow }
