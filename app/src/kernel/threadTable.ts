// The standard thread table: proposals for the thread editor, with the nominal
// diameter, pitch and tap drill each carries. It is a list of proposals only:
// any positive nominal and pitch (pitch below nominal) is a valid thread, and
// the numbers are millimetres whatever the document unit is.

export type ThreadSystem = 'metric' | 'unc' | 'unf'

export interface ThreadEntry {
  // A non-M thread's human name, such as `1/4-20 UNC`; metric entries omit it
  // because their text is derived from the numbers.
  name?: string
  system: ThreadSystem
  // The thread's own (major) diameter in millimetres.
  nominal: number
  pitch: number
  // The drill that prepares the hole for this thread.
  tapDrill: number
}

/** The two numbers and optional name a thread carries. */
export interface ThreadLike {
  nominal: number
  pitch: number
  name?: string
}

// The included point angle of a general-purpose twist drill (DIN 1414 / ANSI
// jobber), the default for a blind hole's drill-point tip. Shared by the editor
// default and the kernel so an absent `tip_angle` means the same cone in both.
export const DRILL_POINT_ANGLE = 118

export const THREAD_TABLE: readonly ThreadEntry[] = [
  { system: 'metric', nominal: 2, pitch: 0.4, tapDrill: 1.6 },
  { system: 'metric', nominal: 2.5, pitch: 0.45, tapDrill: 2.05 },
  { system: 'metric', nominal: 3, pitch: 0.5, tapDrill: 2.5 },
  { system: 'metric', nominal: 4, pitch: 0.7, tapDrill: 3.3 },
  { system: 'metric', nominal: 5, pitch: 0.8, tapDrill: 4.2 },
  { system: 'metric', nominal: 6, pitch: 1, tapDrill: 5 },
  { system: 'metric', nominal: 8, pitch: 1.25, tapDrill: 6.8 },
  { system: 'metric', nominal: 10, pitch: 1.5, tapDrill: 8.5 },
  { system: 'metric', nominal: 12, pitch: 1.75, tapDrill: 10.2 },
  { system: 'metric', nominal: 14, pitch: 2, tapDrill: 12 },
  { system: 'metric', nominal: 16, pitch: 2, tapDrill: 14 },
  { system: 'metric', nominal: 18, pitch: 2.5, tapDrill: 15.5 },
  { system: 'metric', nominal: 20, pitch: 2.5, tapDrill: 17.5 },
  { system: 'metric', nominal: 22, pitch: 2.5, tapDrill: 19.5 },
  { system: 'metric', nominal: 24, pitch: 3, tapDrill: 21 },
  { system: 'unc', name: '1/4-20 UNC', nominal: 6.35, pitch: 1.27, tapDrill: 5.1054 },
  { system: 'unc', name: '5/16-18 UNC', nominal: 7.9375, pitch: 1.4111, tapDrill: 6.5278 },
  { system: 'unc', name: '3/8-16 UNC', nominal: 9.525, pitch: 1.5875, tapDrill: 7.9375 },
  { system: 'unf', name: '1/4-28 UNF', nominal: 6.35, pitch: 0.9071, tapDrill: 5.4102 },
  { system: 'unf', name: '5/16-24 UNF', nominal: 7.9375, pitch: 1.0583, tapDrill: 6.9088 },
  { system: 'unf', name: '3/8-24 UNF', nominal: 9.525, pitch: 1.0583, tapDrill: 8.4328 },
]

const MATCH_TOLERANCE = 1e-6

const sameSize = (a: number, b: number): boolean => Math.abs(a - b) <= MATCH_TOLERANCE

/** The table entry with these numbers, or null when none matches. */
export function threadEntryFor(nominal: number, pitch: number): ThreadEntry | null {
  return THREAD_TABLE.find((entry) => sameSize(entry.nominal, nominal) && sameSize(entry.pitch, pitch)) ?? null
}

/** The table entry a stored thread spec matches, or null for an own size. */
export function matchingThreadEntry(thread: ThreadLike): ThreadEntry | null {
  return threadEntryFor(thread.nominal, thread.pitch)
}

/** The text a thread is called everywhere: its own name when it has one,
 *  else the metric form of its two numbers. */
export function threadName(thread: ThreadLike): string {
  return thread.name !== undefined && thread.name !== '' ? thread.name : `M${thread.nominal}x${thread.pitch}`
}

/** The drill that prepares a hole for this thread: the published value of a
 *  matching table entry, else the general nominal-minus-pitch rule. */
export function tapDrill(thread: ThreadLike): number {
  const entry = matchingThreadEntry(thread)
  return entry === null ? thread.nominal - thread.pitch : entry.tapDrill
}

/**
 * The proposal for a bore of this diameter (millimetres): the entry whose tap
 * drill or nominal is nearest. A tap drill wins a tie, since a 5 mm bore is what
 * M6 is tapped into as well as M5's nominal. The first entry when the diameter
 * is no number (an expression that does not evaluate).
 */
export function nearestThread(diameter: number): ThreadEntry {
  let best = THREAD_TABLE[0]
  let distance = Infinity
  for (const size of ['tapDrill', 'nominal'] as const) {
    for (const entry of THREAD_TABLE) {
      const off = Math.abs(entry[size] - diameter)
      // The slack keeps an inch diameter's rounding from breaking a tie.
      if (off < distance - 1e-6) {
        best = entry
        distance = off
      }
    }
  }
  return best
}

/**
 * The proposal for a shaft of this diameter (millimetres): the entry whose
 * nominal is nearest, since a 5 mm shaft is M5 and not M6's tap drill.
 */
export function nearestShaftThread(diameter: number): ThreadEntry {
  let best = THREAD_TABLE[0]
  let distance = Infinity
  for (const entry of THREAD_TABLE) {
    const off = Math.abs(entry.nominal - diameter)
    if (off < distance - 1e-6) {
      best = entry
      distance = off
    }
  }
  return best
}

/** The option label: the thread's text and the drill a hole should carry. */
export function threadLabel(entry: ThreadEntry): string {
  return `${threadName(entry)} (drill ${entry.tapDrill})`
}

/** The spec a proposal entry writes into the document. */
export function threadSpecOf(entry: ThreadEntry): ThreadLike {
  return {
    nominal: entry.nominal,
    pitch: entry.pitch,
    ...(entry.name !== undefined && { name: entry.name }),
  }
}
