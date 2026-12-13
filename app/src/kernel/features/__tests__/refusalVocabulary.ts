// Any cause, limit, fix or kernel code in a blend refusal is a regression: the
// sentence says what failed and what was asked, nothing else (user decision,
// 2026-12-13). A diagnosis guessed from a measurement was sometimes wrong (a
// radius that promised a limit refused below it too), so none is allowed back
// in. Test-only: the product never reads this regex, and it lives here rather
// than beside the message builder so it cannot be bundled.
export const FORBIDDEN =
  /use <|consumes|try a smaller|tangent|near-tangent|end face|because|build_failed|build_not_done|maker_failed|no_edges_applied|invalid geometry/
