import type { SchemaData } from './widgets/fieldTypes'

/**
 * The sub-dict a feature editor reads.
 *
 * A feature's editable fields live in a per-kind sub-dict, and its editor schema
 * names that sub-dict at run time (`schema.subKey`), so the union cannot be
 * narrowed to one member here. This is the one place that read erases the
 * feature type; the form and the pure arming rule both come through it, so the
 * erasure stays counted once by the feature-union ratchet.
 */
export function schemaBagOf(feature: { kind: string }): SchemaData {
  return feature as unknown as SchemaData
}
