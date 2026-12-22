// The clipboard envelope every Oversolved clip shares: a JSON object whose magic
// key `oversolved` holds the format version, and a `kind` tag that says which
// reader owns the body. Each clip module (sketch entities, assembly parts)
// validates only its own kind; this module answers the three questions before
// that: is it our text at all, is it a format this build reads, and is it the
// kind the paste target takes. A named other kind is refused in words, so a
// sketch paste of assembly parts says what the clipboard holds.

/** The envelope's magic key. A JSON object without it is not our text. */
export const CLIPBOARD_MAGIC = 'oversolved'

/** The one envelope version this build writes and reads. */
export const CLIPBOARD_VERSION = 1

/** Every kind this build writes. */
export type ClipKind = 'sketch-entities' | 'assembly-parts'

/** What each kind is called in a toast, and where it can be pasted. */
const KIND_WORDS: Record<ClipKind, string> = {
  'sketch-entities': 'sketch geometry',
  'assembly-parts': 'assembly parts',
}

const TARGET_WORDS: Record<ClipKind, string> = {
  'sketch-entities': 'a sketch',
  'assembly-parts': 'an assembly',
}

/** One untyped clip row, before the field checks narrow it. */
export interface RawRow {
  [key: string]: unknown
}

export const isRecord = (value: unknown): value is RawRow =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The kind a clip names, in the toast's words; an unknown kind is echoed. */
export function clipKindWords(kind: unknown): string {
  if (kind === 'sketch-entities' || kind === 'assembly-parts') return KIND_WORDS[kind]
  return typeof kind === 'string' ? kind : JSON.stringify(kind) ?? String(kind)
}

/** The refusal for a clip of another kind than the paste target takes. */
export function foreignKind(kind: unknown, target: ClipKind): string {
  return `The clipboard holds ${clipKindWords(kind)}, which cannot be pasted into ${TARGET_WORDS[target]}.`
}

/** The refusal for a clip written by a newer build. `noun` is what the reader
 *  calls its payload ("geometry", "parts"). */
export function newerFormat(version: number, noun: string): string {
  return `The clipboard holds ${noun} from a newer Oversolved (format ${version}); this version reads format ${CLIPBOARD_VERSION}.`
}

/**
 * Check the envelope of a parsed clip for the reader of `target`. Returns the
 * raw object for that reader's own field checks, or the sentence the toast
 * shows. `notOurs` is the reader's own "not our text" message, since what the
 * clipboard does not hold depends on who is asking.
 */
export function checkEnvelope(
  value: unknown,
  target: ClipKind,
  messages: { notOurs: string; noun: string },
): { ok: true; row: RawRow } | { ok: false; reason: string } {
  if (!isRecord(value)) return { ok: false, reason: messages.notOurs }
  const version = value[CLIPBOARD_MAGIC]
  if (typeof version !== 'number') return { ok: false, reason: messages.notOurs }
  if (version !== CLIPBOARD_VERSION) return { ok: false, reason: newerFormat(version, messages.noun) }
  // A missing kind is not a recognizable envelope; a named other kind is our
  // format but a payload this reader does not take.
  if (typeof value.kind !== 'string') return { ok: false, reason: messages.notOurs }
  if (value.kind !== target) return { ok: false, reason: foreignKind(value.kind, target) }
  return { ok: true, row: value }
}

/** Parse clipboard text as JSON, or null when it is not JSON at all. */
export function parseJsonText(text: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(text) }
  } catch {
    return null
  }
}
