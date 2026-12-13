// The one sentence a refused fillet or chamfer gets: it says the build was not
// possible and what was asked, and it stops there. A cause guessed from a
// measurement was sometimes wrong (the fillet promised "use < 0.330224" and the
// same edge refused below that too), and a wrong claim costs more than an
// honest "not possible" (user decision, 2026-12-13). Do not add a diagnosis,
// limit or fix here; this module is pure so the rule can be tested as a rule.

/** A number in the six-significant-digit form the kernel's other refusals use
 *  (`kernel/features/shell.ts`), so an expression-derived value cannot print its
 *  full float tail into the sentence. */
export function shown(value: number): string {
  return String(Number(value.toPrecision(6)))
}

/** `<part>: could not be built with <asked> on the picked edge(s)`, the body of
 *  a whole-group refusal. The caller prefixes the feature kind. */
export function refusedBlend(part: string, asked: string): string {
  return `${part}: could not be built with ${asked} on the picked edge(s)`
}

/** One edge the modifier skipped out of a batch, named by its authored position
 *  and geometry. Which edge refused is a fact the kernel reported. */
export function refusedEdge(index: number | string, label: string): string {
  return `edges[${index}] (${label}): could not be built`
}
