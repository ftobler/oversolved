// The assembly-document JSON Schema, generated from `part-core` and served as an
// MCP resource beside the part schema. The generated file is the only source:
// this module inlines it and stamps the resource envelope.

import generated from './generated/assemblyDocSchema.json' with { type: 'json' }
import { generatedSchema, type JsonSchema } from './partDocSchema'

export const ASSEMBLY_DOC_SCHEMA_URI = 'oversolved://schema/assembly-document'

export const ASSEMBLY_DOC_SCHEMA: JsonSchema = generatedSchema(generated, {
  id: ASSEMBLY_DOC_SCHEMA_URI,
  title: 'Oversolved assembly document',
})

/** The schema as JSON text, for the MCP resource payload. */
export const ASSEMBLY_DOC_SCHEMA_JSON = JSON.stringify(ASSEMBLY_DOC_SCHEMA, null, 2)
