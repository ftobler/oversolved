// The transform's translation kinds: which authored fields each one reads, the
// inference an old document without `kind` means, and the editor labels. One
// table, read by the kernel, the drive and the editor, so the three cannot
// drift. The stored document keeps another mode's values; only the active row
// set is shown and a setter for a field the active kind does not read is
// refused by name.

import type { TransformTranslationKind } from '@/types/cad'

export type { TransformTranslationKind } from '@/types/cad'

export const TRANSFORM_TRANSLATION_KINDS: readonly TransformTranslationKind[] = [
  'manual', 'target', 'direction_distance', 'directive_length',
]

export const TRANSFORM_TRANSLATION_KIND_LABELS: Record<TransformTranslationKind, string> = {
  manual: 'Manual',
  target: 'Target',
  direction_distance: 'Direction + Distance',
  directive_length: 'Directive length',
}

/** The translation fields a kind owns. Rotation and scale fields sit outside
 *  the table and stay valid in every kind. */
export const TRANSFORM_TRANSLATION_FIELDS = [
  'translation', 'translation_from', 'translation_to', 'direction_query', 'distance', 'invert',
] as const

export const TRANSFORM_TRANSLATION_KIND_FIELDS: Record<TransformTranslationKind, readonly string[]> = {
  manual: ['translation'],
  target: ['translation_from', 'translation_to'],
  direction_distance: ['direction_query', 'distance', 'invert'],
  directive_length: ['direction_query', 'invert'],
}

export function isTransformTranslationKind(value: unknown): value is TransformTranslationKind {
  return typeof value === 'string' && (TRANSFORM_TRANSLATION_KINDS as readonly string[]).includes(value)
}

/** The fields the kind inference reads from a stored or authored transform. */
export interface TransformTranslationKindInput {
  kind?: unknown
  translation_from?: unknown
  translation_to?: unknown
}

/** The kind a stored or authored transform means. An absent kind is inferred
 *  so old documents do not move: both point refs present is the legacy target
 *  pair, anything else is manual (a lone ref is ignored, as before). */
export function transformTranslationKindOf(def: TransformTranslationKindInput): TransformTranslationKind {
  const kind = def.kind
  if (isTransformTranslationKind(kind)) return kind
  const from = typeof def.translation_from === 'string' && def.translation_from !== ''
  const to = typeof def.translation_to === 'string' && def.translation_to !== ''
  return from && to ? 'target' : 'manual'
}

export function isTransformTranslationField(field: string): boolean {
  return (TRANSFORM_TRANSLATION_FIELDS as readonly string[]).includes(field)
}

/** Why a field cannot be set under the kind, or null when the kind reads it
 *  (or the field is not a translation field at all). */
export function unreadTransformFieldProblem(kind: TransformTranslationKind, field: string): string | null {
  if (!isTransformTranslationField(field)) return null
  return TRANSFORM_TRANSLATION_KIND_FIELDS[kind].includes(field)
    ? null
    : `${field} is not read in ${kind} mode`
}
