// The knurl table and the text of a surface mark. A knurl's text is its own
// name when given, else the DIN 82 code for its pattern and its pitch; a
// thread's text is its own name when given, else M<nominal>x<pitch>.

import type { KnurlPattern, KnurlSpec, MarkSpec } from '../types/cad'
import { threadName } from './threadTable'

export interface KnurlPatternEntry {
  value: KnurlPattern
  label: string
  din: string
}

export const KNURL_PATTERNS: readonly KnurlPatternEntry[] = [
  { value: 'straight', label: 'Straight', din: 'RAA' },
  { value: 'diagonal_left', label: 'Diagonal left', din: 'RBL' },
  { value: 'diagonal_right', label: 'Diagonal right', din: 'RBR' },
  { value: 'diamond', label: 'Diamond', din: 'RGE' },
]

export const KNURL_PITCHES: readonly number[] = [0.5, 0.6, 0.8, 1, 1.2, 1.6]

export const DEFAULT_KNURL: KnurlSpec = { pattern: 'diamond', pitch: 0.8 }

export function knurlPatternEntry(pattern: KnurlPattern): KnurlPatternEntry {
  return KNURL_PATTERNS.find(entry => entry.value === pattern) ?? KNURL_PATTERNS[3]!
}

export function knurlText(spec: KnurlSpec): string {
  if (spec.name !== undefined && spec.name !== '') return spec.name
  return `DIN 82 ${knurlPatternEntry(spec.pattern).din} ${String(spec.pitch)}`
}

/** The text a surface mark is called everywhere. */
export function markText(mark: MarkSpec): string {
  return mark.type === 'thread' ? threadName(mark) : knurlText(mark)
}

/** The whole number of knurl ridges around a wall: the circumference over the
 *  pitch, rounded so the pattern meets itself at the face's seam. */
export function knurlRidgeCount(radius: number, pitch: number): number {
  if (!(radius > 0) || !(pitch > 0)) return 1
  return Math.max(1, Math.round((2 * Math.PI * radius) / pitch))
}

export function knurlSpecOf(mark: unknown): KnurlSpec | null {
  if (mark === null || typeof mark !== 'object') return null
  const spec = mark as Partial<KnurlSpec> & { type?: unknown }
  if (spec.type !== 'knurl') return null
  if (!KNURL_PATTERNS.some(entry => entry.value === spec.pattern)) return null
  const pitch = Number(spec.pitch)
  if (!Number.isFinite(pitch) || pitch <= 0) return null
  const name = typeof spec.name === 'string' && spec.name !== '' ? spec.name : undefined
  return name === undefined
    ? { pattern: spec.pattern as KnurlPattern, pitch }
    : { pattern: spec.pattern as KnurlPattern, pitch, name }
}

export function knurlPatternCode(pattern: KnurlPattern): number {
  return KNURL_PATTERNS.findIndex(entry => entry.value === pattern) + 1
}
