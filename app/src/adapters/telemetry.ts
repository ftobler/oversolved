// Telemetry capability: where a bug report goes.
//
// There is nowhere to send one -- the app is the browser tab -- so the report is
// rendered to a Markdown file the user downloads and forwards themselves. The
// debug panel calls `backendBundle.telemetry.send` and stays ignorant of that:
// the sink is a port precisely so "where reports land" can change (an issue
// tracker, a support address) without the panel learning about it.
//
// Markdown rather than JSON because a downloaded report has a human next stop:
// the user pastes it into an issue tracker or a chat. The bulky attachments stay
// fenced JSON inside it so they remain machine-readable for whoever triages.

import type { ReportContext } from '@/stores/reportContext'
import { linkReferences, selectionSetAnchors } from '@/utils/core/reportReferences'
import { roundTo } from '@/utils/core/round'

export type BugReport = Record<string, unknown>

export interface BugReportSink {
  send(report: BugReport): Promise<void>
}

function jsonBlock(value: unknown): string {
  return '```json\n' + JSON.stringify(value, null, 2) + '\n```'
}

// Keys the formatter gives a shaped rendering to. Anything else the debug panel
// starts attaching later still reaches the file as a generic JSON section rather
// than being silently dropped.
const SHAPED_KEYS = ['title', 'description', 'doc', 'selection', 'selectionSets', 'rollback', 'history', 'context']

interface RenderedPick {
  query?: unknown
  label?: unknown
  rollback?: unknown
  barFeatureLabel?: unknown
  editingFeatureLabel?: unknown
}

function pickLabel(pick: RenderedPick): string {
  if (typeof pick.label === 'string' && pick.label.trim()) return pick.label
  if (typeof pick.query === 'string' && pick.query.trim()) return pick.query
  return 'Pick'
}

// The list line says where the pick was made, which is the half a triager
// cannot recover from the document: the bar may sit somewhere else today.
function barPlace(pick: RenderedPick): string {
  if (typeof pick.barFeatureLabel === 'string' && pick.barFeatureLabel) {
    return `after ${pick.barFeatureLabel}`
  }
  if (typeof pick.rollback === 'number') {
    return `with the bar at ${pick.rollback}`
  }
  return 'with the bar at the end'
}

function pickOrigin(pick: RenderedPick): string {
  return typeof pick.editingFeatureLabel === 'string' && pick.editingFeatureLabel
    ? `picked while editing ${pick.editingFeatureLabel}, ${barPlace(pick)}`
    : `picked ${barPlace(pick)}`
}

function pointText(point: readonly number[]): string {
  return `(${point.map(v => roundTo(v, 1e3)).join(', ')})`
}

// Sentences for the reader, names only; the ids and the full-precision camera
// are in the JSON below them.
function renderContext(context: ReportContext): string[] {
  const { editing, tool, pickField, camera, sectionView, constraintSymbols } = context
  const lines: string[] = []
  if (editing === undefined) {
    lines.push('No editor was open.')
  } else {
    const subject = editing ? `Editing ${editing.label}` : 'Nothing being edited'
    lines.push(tool === undefined ? `${subject}.` : `${subject}, ${tool ?? 'no'} tool active.`)
  }
  if (pickField) lines.push(`Picking for the ${pickField.field} field of ${pickField.label}.`)
  if (camera) {
    lines.push([
      `Camera at ${pointText(camera.position)}`,
      `looking at ${pointText(camera.target)}`,
      `up ${pointText(camera.up)}`,
      `zoom ${roundTo(camera.zoom, 1e3)}`,
      `${camera.projection} projection`,
      `viewport ${Math.round(camera.width)} x ${Math.round(camera.height)}.`,
    ].join(', '))
  }
  const view = [
    ...(sectionView === undefined ? [] : [`Section view ${sectionView ? 'on' : 'off'}.`]),
    ...(constraintSymbols === undefined ? [] : [`Constraint symbols ${constraintSymbols ? 'shown' : 'hidden'}.`]),
  ]
  if (view.length > 0) lines.push(view.join(' '))
  return ['## Context', ...lines, jsonBlock(context)]
}

function selectionSetName(set: unknown, index: number): string {
  const name = (set as { name?: unknown } | null)?.name
  return typeof name === 'string' && name.trim() ? name : `set${index + 1}`
}

// The name is free text, but a report built elsewhere still must not inject
// markup into the raw heading.
function escapeHeadingText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function renderSelectionSets(sets: unknown[], description: string | null): string[] {
  const names = sets.map(selectionSetName)
  const anchors = selectionSetAnchors(names)
  const sections: string[] = []
  // The description goes first and links into the sections below it. Each
  // heading carries its own id because a Markdown auto anchor is renderer
  // specific and would otherwise follow the pick count.
  if (description && description.trim()) {
    sections.push(linkReferences(description.trim(), names))
  }
  sets.forEach((raw, i) => {
    const name = names[i]
    const picks = Array.isArray((raw as { picks?: unknown })?.picks)
      ? (raw as { picks: RenderedPick[] }).picks
      : []
    sections.push(`<h2 id="${anchors[i]}">Selection set: ${escapeHeadingText(name)}</h2>`)
    sections.push(`${picks.length} ${picks.length === 1 ? 'pick' : 'picks'}`)
    for (const pick of picks) {
      sections.push(`- ${pickLabel(pick)} - ${pickOrigin(pick)}`)
    }
    sections.push(jsonBlock(raw))
  })
  return sections
}

function renderRollback(rollback: unknown): string {
  if (typeof rollback === 'number') return `Bar position: ${rollback}`
  return 'Bar at the end'
}

export function formatBugReportMarkdown(report: BugReport): string {
  const title = typeof report.title === 'string' && report.title.trim()
    ? report.title.trim()
    : 'Bug report'
  const sections: string[] = [`# ${title}`]
  const description = typeof report.description === 'string' ? report.description : null
  const selectionSets = Array.isArray(report.selectionSets) ? report.selectionSets : null

  if (selectionSets) {
    sections.push(...renderSelectionSets(selectionSets, description))
  } else if (description && description.trim()) {
    sections.push(description.trim())
  }

  if (report.context) sections.push(...renderContext(report.context as ReportContext))

  if (report.doc !== undefined) {
    sections.push('## Document', jsonBlock(report.doc))
  }

  // Old reports and other callers still attach a flat selection; keep its
  // rendering so a forwarded file from an older build reads as it did.
  if (report.selection !== undefined) {
    const items = Array.isArray(report.selection) ? report.selection : null
    sections.push(items ? `## Selection (${items.length} items)` : '## Selection')
    sections.push(jsonBlock(report.selection))
  }

  if (report.rollback !== undefined) {
    sections.push('## Rollback', renderRollback(report.rollback))
  }

  if (report.selectionSets !== undefined && !selectionSets) {
    sections.push('## Selection sets', jsonBlock(report.selectionSets))
  }

  if (report.history !== undefined) {
    const entries = Array.isArray(report.history) ? report.history : null
    if (!entries) {
      sections.push('## Edit history', jsonBlock(report.history))
    } else {
      // The panel attaches {mutation, label} pairs; the label is the human index
      // into the history, the mutation the payload a maintainer replays.
      sections.push(`## Edit history (${entries.length} items)`)
      entries.forEach((entry, i) => {
        const e = entry as { mutation?: unknown; label?: unknown }
        const label = typeof e?.label === 'string' ? e.label : `Entry ${i + 1}`
        sections.push(`${i + 1}. ${label}`, jsonBlock(e?.mutation ?? entry))
      })
    }
  }

  for (const [key, value] of Object.entries(report)) {
    if (SHAPED_KEYS.includes(key)) continue
    sections.push(`## ${key}`, jsonBlock(value))
  }

  return sections.join('\n\n') + '\n'
}

// The filename is the only thing a maintainer sees before opening the file, so
// it carries both halves of the report's identity: when it happened, then what
// the user called it. Local time, because the timestamp is read by the human who
// filed it; minute resolution, because that is enough to sort a day's reports.
function timestamp(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '_',
    pad(now.getHours()),
    pad(now.getMinutes()),
  ].join('')
}

// Anything a filesystem or an upload form could choke on collapses to a single
// underscore; the title keeps its own casing so it still reads as the sentence
// the user typed.
function titleSlug(title: unknown): string {
  const slug = (typeof title === 'string' ? title : '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60)
    .replace(/_+$/, '')
  return slug || 'bug_report'
}

export function bugReportFilename(report: BugReport, now: Date = new Date()): string {
  return `${timestamp(now)}_${titleSlug(report.title)}.md`
}

// Land the report at the browser download edge, the same way STEP/STL export
// already does (Blob -> object URL -> anchor click).
export class DownloadBugReportSink implements BugReportSink {
  async send(report: BugReport): Promise<void> {
    const blob = new Blob([formatBugReportMarkdown(report)], { type: 'text/markdown' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = bugReportFilename(report)
    a.click()
    URL.revokeObjectURL(url)
  }
}
