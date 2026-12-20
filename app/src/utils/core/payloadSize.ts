// Rough byte footprint of an IndexedDb payload, used by the derived-artifact
// caches to budget storage by size instead of only by document count. Typed
// arrays count their backing bytes directly, strings count UTF-16 units, and
// plain values are walked recursively. The estimate is for eviction policy,
// never for quota accounting, so precision is not the point.
export function estimatePayloadBytes(value: unknown, seen = new Set<object>()): number {
  if (value === null || value === undefined) return 0
  if (typeof value === 'string') return value.length * 2
  if (typeof value === 'number' || typeof value === 'bigint') return 8
  if (typeof value === 'boolean') return 1
  if (ArrayBuffer.isView(value)) return value.byteLength
  if (value instanceof ArrayBuffer) return value.byteLength
  if (typeof value !== 'object') return 0
  if (seen.has(value)) return 0
  seen.add(value)
  if (Array.isArray(value)) {
    let total = 0
    for (const item of value) total += estimatePayloadBytes(item, seen)
    return total
  }
  let total = 0
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    total += key.length * 2 + estimatePayloadBytes(child, seen)
  }
  return total
}
