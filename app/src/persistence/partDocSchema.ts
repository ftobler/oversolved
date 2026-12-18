// The part-document JSON Schema, generated from `part-core` by `just doc-types`
// and served as an MCP resource. This module only inlines the generated
// `$defs` references and stamps the resource envelope; every field, enum and
// requirement comes from the Rust mirror, so a document type change regenerates
// the contract instead of drifting from a second hand-written copy.
//
// The served schema keeps draft-07 because the drive's strict check and the
// corpus tests read that subset. `$defs` are inlined so those readers see the
// same shape the earlier hand-written schema had.

import generated from './generated/partDocSchema.json' with { type: 'json' }
import type { FeatureKind } from '@/types/cad'

export type JsonSchema = Record<string, unknown>

export const PART_DOC_SCHEMA_URI = 'oversolved://schema/part-document'

function isRecord(value: unknown): value is JsonSchema {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Inline every local `$ref` against the generated `$defs`. A `$ref` beside a
 *  description (or the legacy `deprecated` mark) keeps its sibling keywords, so
 *  a field annotation survives the dereference. */
function inlineRefs(node: unknown, defs: JsonSchema): unknown {
  if (Array.isArray(node)) return node.map(entry => inlineRefs(entry, defs))
  if (!isRecord(node)) return node
  const reference = node.$ref
  if (typeof reference === 'string' && reference.startsWith('#/$defs/')) {
    const target = defs[reference.slice('#/$defs/'.length)]
    if (target === undefined) throw new Error(`part schema has no definition for ${reference}`)
    const resolved = inlineRefs(target, defs)
    const siblings: JsonSchema = {}
    for (const [key, value] of Object.entries(node)) {
      if (key !== '$ref') siblings[key] = inlineRefs(value, defs)
    }
    if (Object.keys(siblings).length === 0) return resolved
    const merged: JsonSchema = { ...(isRecord(resolved) ? resolved : {}), ...siblings }
    // A field keeps its own sentence beside the rule the referenced type
    // carries: the expression grammar AND the field's blind-sweep note, the
    // mate's "expressions are refused" note, and so on.
    const typeDescription = isRecord(resolved) && typeof resolved.description === 'string'
      ? resolved.description
      : null
    if (typeDescription !== null && typeof siblings.description === 'string'
      && siblings.description !== typeDescription) {
      merged.description = `${typeDescription} ${siblings.description}`
    }
    return merged
  }
  const out: JsonSchema = {}
  for (const [key, value] of Object.entries(node)) {
    if (key === '$defs') continue
    out[key] = inlineRefs(value, defs)
  }
  return out
}

/** Inline a generated schema and stamp the resource envelope on it. */
export function generatedSchema(
  value: unknown,
  envelope: { id: string; title: string },
): JsonSchema {
  const raw = isRecord(value) ? value : {}
  const defs = isRecord(raw.$defs) ? raw.$defs : {}
  const inlined = inlineRefs(raw, defs) as JsonSchema
  return {
    ...inlined,
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id: envelope.id,
    title: envelope.title,
  }
}

export const PART_DOC_SCHEMA: JsonSchema = generatedSchema(generated, {
  id: PART_DOC_SCHEMA_URI,
  title: 'Oversolved part document',
})

/** The schema as JSON text, for the MCP resource payload. */
export const PART_DOC_SCHEMA_JSON = JSON.stringify(PART_DOC_SCHEMA, null, 2)

const FEATURE_BRANCHES = (() => {
  const properties = PART_DOC_SCHEMA.properties as
    | { features?: { items?: { oneOf?: JsonSchema[] } } }
    | undefined
  return properties?.features?.items?.oneOf ?? []
})()

function branchOf(kind: FeatureKind): JsonSchema | undefined {
  return FEATURE_BRANCHES.find(
    branch => (branch.properties as { kind?: { const?: string } } | undefined)?.kind?.const === kind,
  )
}

// Keyed by the generated feature union, so a kind added to the mirror is in
// this table the moment it is generated.
export const FEATURE_SCHEMA_BY_KIND = Object.fromEntries(
  FEATURE_BRANCHES.map(branch => {
    const kind = (branch.properties as { kind: { const: FeatureKind } }).kind.const
    return [kind, branch]
  }),
) as Record<FeatureKind, JsonSchema>

/** The key a feature kind nests its authored params under; null when the kind
 *  keeps them feature-level (sketch, import_step, origin). The plane kind's
 *  payload is its `definition`; every payload kind names the key after itself. */
export function featureParamKey(kind: FeatureKind): string | null {
  const properties = branchOf(kind)?.properties as Record<string, JsonSchema> | undefined
  if (properties === undefined) return null
  if (properties[kind] !== undefined) return kind
  if (kind === 'plane' && properties.definition !== undefined) return 'definition'
  return null
}

/** The schema of the object under a feature kind's param key, or null for a
 *  kind with no such container. */
export function featureParamsSchema(kind: FeatureKind): JsonSchema | null {
  const key = featureParamKey(kind)
  if (key === null) return null
  const properties = branchOf(kind)?.properties as Record<string, JsonSchema> | undefined
  return properties?.[key] ?? null
}

/** The authored field names of a feature kind's param container. A deprecated
 *  property (the legacy `depth` alias) is served for the loader but is not an
 *  authored field, so the catalog never offers it. */
export function featureFieldNames(kind: FeatureKind): string[] {
  const params = featureParamsSchema(kind)
  if (params === null) return []
  const properties = params.properties as Record<string, JsonSchema>
  return Object.keys(properties).filter(name => properties[name].deprecated !== true)
}

/** The plane definition object: both the plane feature's `definition` payload
 *  and the fields `set_plane_definition_field` may name. */
export function planeDefinitionSchema(): JsonSchema {
  const params = featureParamsSchema('plane')
  if (params === null) throw new Error('plane feature schema has no definition')
  return params
}

/** The generated finish schema, read beside `PartStyleEntry.finish`. The drive
 *  value rules and the loader both hold the same shape while the Rust enum
 *  stays the one source of kinds and axes. */
export function partFinishSchema(): JsonSchema {
  const properties = PART_DOC_SCHEMA.properties as Record<string, JsonSchema> | undefined
  const partStyle = properties?.part_style
  const entry = partStyle?.additionalProperties as JsonSchema | undefined
  const entryProperties = entry?.properties as Record<string, JsonSchema> | undefined
  const finish = entryProperties?.finish
  if (!isRecord(finish)) throw new Error('part schema has no PartStyleEntry.finish definition')
  return finish
}
