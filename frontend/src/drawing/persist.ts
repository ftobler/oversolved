// Drawing persistence at the TypeScript edge: the workspace stores YAML, and
// the engine speaks JSON. Load parses YAML and stringifies the object into the
// engine's open; save reads the engine's snapshot and writes YAML. Neither side
// keeps a second document: the YAML text is the store's representation of what
// the engine already owns.

import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

export type DrawingYamlResult =
  | { ok: true; json: string }
  | { ok: false; message: string }

/** Parse the stored YAML into the JSON text the engine opens. */
export function drawingYamlToJson(text: string): DrawingYamlResult {
  let parsed: unknown
  try {
    parsed = parseYaml(text)
  } catch (error) {
    return { ok: false, message: `the drawing YAML cannot be read: ${messageOf(error)}` }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, message: 'a drawing document must be a YAML object' }
  }
  try {
    return { ok: true, json: JSON.stringify(parsed) }
  } catch (error) {
    return { ok: false, message: `the drawing cannot be written as JSON: ${messageOf(error)}` }
  }
}

/** The saved YAML text of an engine snapshot. */
export function drawingJsonToYaml(json: string): string {
  return stringifyYaml(JSON.parse(json) as unknown)
}

/**
 * Save a drawing handle. `kind: drawing` stays in the payload, so the stored
 * file names its own document kind the way a part or assembly does.
 */
export function saveDrawingYaml(handle: { docJson(): string }): string {
  return drawingJsonToYaml(handle.docJson())
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
