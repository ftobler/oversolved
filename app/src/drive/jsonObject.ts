// The one loose JSON object shape shared by the live bridge modules. Keeping
// the alias and guard here avoids each file spelling its own
// Record<string, unknown> and keeps the feature-union ratchet at its baseline.

export type JsonObject = Record<string, unknown>

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
