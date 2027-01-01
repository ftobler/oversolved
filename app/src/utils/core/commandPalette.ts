// The command palette's entry policy and search. It only shapes the specs the
// active editor already registered, so a palette row is the same spec, verdict
// and dialog routing the toolbar and key bindings use.
import type { CommandName } from '@/utils/core/commandNames'
import type {
  CommandCategory,
  CommandContext,
  CommandDialogKey,
  ErasedCommandSpec,
} from '@/utils/core/commandSpec'

export interface PaletteEntry {
  id: CommandName
  label: string
  shortcut?: string
  category: CommandCategory
  description?: string
  dialog?: CommandDialogKey
  verdict: true | string
}

export type PaletteVerdicts =
  | ReadonlyMap<CommandName, true | string>
  | Readonly<Partial<Record<CommandName, true | string>>>

export type PaletteDialogAdapters = Partial<Record<CommandDialogKey, () => void>>

function verdictOf(verdictById: PaletteVerdicts, id: CommandName): true | string {
  const map = verdictById as ReadonlyMap<CommandName, true | string>
  if (typeof map.get === 'function') {
    return map.get(id) ?? `unknown command "${id}"`
  }
  return (verdictById as Partial<Record<CommandName, true | string>>)[id] ?? `unknown command "${id}"`
}

/**
 * The specs the palette lists: commands that accept no payload, plus
 * dialog-keyed commands whose page adapter is supplied. A payload a search box
 * cannot invent must never be synthesized, and a dialog-keyed spec without its
 * adapter is dropped rather than run with no payload.
 */
export function paletteEntries<Ctx extends CommandContext>(
  specs: readonly ErasedCommandSpec<Ctx>[],
  verdictById: PaletteVerdicts,
  dialogAdapters: PaletteDialogAdapters = {},
): PaletteEntry[] {
  const entries: PaletteEntry[] = []
  for (const spec of specs) {
    if (spec.dialog !== undefined) {
      if (dialogAdapters[spec.dialog] === undefined) continue
    } else if (spec.params.acceptsNoPayload !== true) {
      continue
    }
    entries.push({
      id: spec.id,
      label: spec.label,
      ...(spec.shortcut !== undefined ? { shortcut: spec.shortcut } : {}),
      category: spec.category,
      ...(spec.description !== undefined ? { description: spec.description } : {}),
      ...(spec.dialog !== undefined ? { dialog: spec.dialog } : {}),
      verdict: verdictOf(verdictById, spec.id),
    })
  }
  return entries
}

function tokensOf(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean)
}

function matchRank(
  tokens: readonly string[],
  phrase: string,
  fields: {
    label: string
    id: string
    shortcut: string
    category: string
    description: string
  },
): number {
  const { label, id, shortcut, category, description } = fields
  if (label.startsWith(phrase)) return 0
  if (label.includes(phrase) || tokens.every(token => label.includes(token))) return 1
  if (
    id.includes(phrase)
    || shortcut.includes(phrase)
    || tokens.every(token => id.includes(token) || shortcut.includes(token))
  ) {
    return 2
  }
  if (
    category.includes(phrase)
    || description.includes(phrase)
    || tokens.every(token => category.includes(token) || description.includes(token))
  ) {
    return 3
  }
  return 4
}

/**
 * Filters entries by every whitespace-separated query token matching at least
 * one field (label, id, shortcut, category, description). Matches rank label
 * prefix, label substring, id/shortcut, category/description, then anything
 * else, preserving spec order within each rank. An empty query keeps spec order.
 */
export function filterPaletteEntries(
  entries: readonly PaletteEntry[],
  query: string,
): PaletteEntry[] {
  const tokens = tokensOf(query)
  if (tokens.length === 0) return [...entries]
  const phrase = tokens.join(' ')
  const ranked: { entry: PaletteEntry; rank: number; index: number }[] = []
  entries.forEach((entry, index) => {
    const fields = {
      label: entry.label.toLowerCase(),
      id: entry.id.toLowerCase(),
      shortcut: (entry.shortcut ?? '').toLowerCase(),
      category: entry.category.toLowerCase(),
      description: (entry.description ?? '').toLowerCase(),
    }
    const haystacks = [fields.label, fields.id, fields.shortcut, fields.category, fields.description]
    if (!tokens.every(token => haystacks.some(field => field.includes(token)))) return
    ranked.push({ entry, rank: matchRank(tokens, phrase, fields), index })
  })
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index)
  return ranked.map(row => row.entry)
}

const INTERACTIVE_SELECTOR = [
  'button',
  'a',
  'li',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="combobox"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="slider"]',
  '[role="listbox"]',
].join(', ')

function isEditableElement(element: Element): boolean {
  const tag = element.tagName.toUpperCase()
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if ((element as HTMLElement).isContentEditable) return true
  return element.closest('[contenteditable]:not([contenteditable="false"])') !== null
}

/**
 * Whether a Space keydown at this target may open the palette. Separate from
 * isEditableTarget on purpose: the opener must also stand down on every
 * focusable interactive control so it does not steal Space from buttons, tree
 * rows, menus and sliders, while clipboard and local-cut guards keep their own
 * narrower rule.
 */
export function isPaletteOpenerTarget(target: EventTarget | null): boolean {
  if (target === null) return true
  const element = target as Partial<Element>
  if (typeof element.closest !== 'function') return true
  const node = target as Element
  if (isEditableElement(node)) return false
  if (element.closest(INTERACTIVE_SELECTOR) !== null) return false
  return true
}
