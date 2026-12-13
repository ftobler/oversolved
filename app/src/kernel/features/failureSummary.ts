// Condense a copy run's refusals into one segment per distinct reason. A
// pattern that refuses nineteen copies with the same refusal used to print
// nineteen near-identical sentences on one line (user review 2026-12-13: one or
// two lines, not the whole failure list). Pure and kernel-free so the rule is
// testable as a rule; the join sites live in patternFeature.ts.

/** One entry's label: the copy number, then the source label when the push
 *  site carried one. The label shape is shared with the push sites in
 *  patternFeature.ts, so every refusal groups the same way. The source part is
 *  lazy so a reason that itself carries `(...)` cannot be read as the label. */
const COPY_ENTRY = /^copy (\d+)( \(source (.*?)\))?: /

/** A number with a fractional part, exponent included. Integers are not in
 *  this shape on purpose: see skeleton(). */
const DECIMAL = /-?\d+\.\d+(?:[eE][+-]?\d+)?/g

/**
 * The grouping key's second half: the reason with every decimal blanked. Two
 * refusals that differ only in the kernel's float tail (`235.24287930941384`
 * against `235.24342736396238`, the jitter that defeats exact matching) are the
 * same failure for the reader, and the first copy's numbers are shown as
 * representative. Integers stay as written because they are where the
 * identities live (`body_ex1_2`, `edges[2]`, a count); blanking them would merge
 * refusals on different parts or edges and hide which ones failed.
 */
function skeleton(reason: string): string {
  return reason.replace(DECIMAL, '#')
}

/** `2-4, 7`: the copies of one group, ascending, consecutive runs collapsed. */
function copyRanges(copies: readonly number[]): string {
  const sorted = [...new Set(copies)].sort((a, b) => a - b)
  const parts: string[] = []
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i]
    let end = start
    while (i + 1 < sorted.length && sorted[i + 1] === end + 1) end = sorted[++i]
    parts.push(start === end ? `${start}` : `${start}-${end}`)
  }
  return parts.join(', ')
}

interface CopyGroup {
  // The source label the entries carried, or null when the label named none.
  // It is part of the grouping key: a multi-source pattern can fail the same
  // grid copy twice, and the label is what tells the two apart.
  source: string | null
  // The first entry's text, printed verbatim when the group is one copy.
  entry: string
  reason: string
  copies: number[]
}

type Segment = { raw: string } | { group: CopyGroup }

function render(segment: Segment): string {
  if ('raw' in segment) return segment.raw
  const { source, entry, reason, copies } = segment.group
  // The established single-failure shape keeps its exact wording: three pins
  // read `copy N` (the one-miss partial report on both the kernel and drive
  // surfaces, and the touching-copy throw). A group whose copies are all one
  // number (the same copy failing on two target parts) is the same single
  // failure and reads the same way.
  if (new Set(copies).size === 1) return entry
  const label = source === null ? '' : ` (source ${source})`
  return `copies ${copyRanges(copies)}${label} failed: ${reason}`
}

/**
 * One line per distinct failure: `copies 2-20 (source X) failed: reason`, in
 * first-appearance order. A group of one prints the entry unchanged, and an
 * entry with no copy label passes through as written where it first appeared.
 * The accepted cost of the one-or-two-line goal: two failures sharing a
 * skeleton merge, and the first copy's numbers stand for the range.
 */
export function summarizeCopyFailures(failures: readonly string[]): string {
  const segments: Segment[] = []
  const byKey = new Map<string, CopyGroup>()
  const seenRaw = new Set<string>()
  for (const failure of failures) {
    const match = COPY_ENTRY.exec(failure)
    if (match === null) {
      // Nothing to group on, so the entry is its own segment. A verbatim
      // repeat is the same text and is printed once, like a group.
      if (seenRaw.has(failure)) continue
      seenRaw.add(failure)
      segments.push({ raw: failure })
      continue
    }
    const copy = Number(match[1])
    const source = match[3] ?? null
    const reason = failure.slice(match[0].length)
    const key = `${source ?? ''}\u0000${skeleton(reason)}`
    const group = byKey.get(key)
    if (group === undefined) {
      const created: CopyGroup = { source, entry: failure, reason, copies: [copy] }
      byKey.set(key, created)
      segments.push({ group: created })
    } else if (!group.copies.includes(copy)) {
      group.copies.push(copy)
    }
  }
  return segments.map(render).join('; ')
}
