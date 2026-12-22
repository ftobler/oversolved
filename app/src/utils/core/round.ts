// Quantized rounding with no other dependency, so a store can round a value
// without pulling the document mutation helpers into its closure.

/** Round to the given quantum; the document's stored grid is
 *  `round` in `utils/yamlMutations/helpers.ts`.
 *  Two edge spellings are folded here because every caller persists what this
 *  returns: a tiny negative would reach the YAML as `-0`, which the repo
 *  elsewhere treats as junk, and a huge finite input overflows `v * quantum` to
 *  Infinity, so the vetted input spelling is kept rather than emerging
 *  non-finite. round(NaN) is still NaN: the finiteness gates beside every caller
 *  stay the gate. */
export const roundTo = (v: number, quantum: number) => {
  const r = Math.round(v * quantum) / quantum
  if (!Number.isFinite(r)) return v
  return r === 0 ? 0 : r  // + 0 folds the -0
}
