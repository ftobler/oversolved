// One fatal-failure surface. A new failure must not grow its own look: this
// scan fails on the old boundary/refusal classes, on a bare `role="alert"`
// failure block and on a retyped "Could not open" title outside the one panel.
//
// The allow list is the review question, not a routine edit. Each entry is a
// place that is not a second failure surface: the panel itself, the read-only
// raw body it hosts, the loader's message builder, and the dialogs whose
// `role="alert"` is inline field validation rather than a page failure.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { collectSourceFiles, liveText, productionFiles, stripComments } from '@/testing/sourceScan'

const SRC = join(__dirname, '..')
const PANEL = 'components/shared/FailurePanel.tsx'

const ALLOWED = new Map([
  [PANEL, 'the one failure surface'],
  ['components/dialogs/RawDocumentView.tsx', 'the read-only raw body and its fixed title'],
  ['persistence/docSchema.ts', 'the loader message builder, never rendered on its own'],
  ['components/dialogs/TilePickerDialog.tsx', 'inline field validation, not a failure surface'],
  ['components/dialogs/ContextMenuDialog.tsx', 'inline field validation, not a failure surface'],
  ['components/dialogs/AssemblyArrayDialog.tsx', 'inline field validation, not a failure surface'],
])

function relative(file: string): string {
  return file.replace(SRC, '').replace(/^[/\\]/, '')
}

function scan(files: string[], test: (text: string) => boolean): string[] {
  const found: string[] = []
  for (const file of files) {
    if (test(liveText(file))) found.push(relative(file))
  }
  return found
}

describe('one fatal-failure surface', () => {
  it('keeps the old failure classes deleted, not merely unused', () => {
    expect(existsSync(join(SRC, 'components/misc/EditorErrorBoundary.css'))).toBe(false)
    expect(existsSync(join(SRC, 'components/dialogs/RawDocumentDialog.tsx'))).toBe(false)
    expect(existsSync(join(SRC, 'components/dialogs/RawDocumentDialog.css'))).toBe(false)

    const old = /error-boundary|assembly-load-failed|raw-document-dialog/
    const hits = scan(
      [...productionFiles(SRC), ...collectSourceFiles(SRC, ['.css'])],
      text => old.test(text),
    )
    expect(hits).toEqual([])
  })

  it('allows a failure alert block only through FailurePanel', () => {
    const hits = productionFiles(SRC)
      .filter(file => /role\s*=\s*["']alert["']/.test(liveText(file)))
      .map(relative)
      .filter(file => !ALLOWED.has(file))
    expect(hits).toEqual([])
  })

  it('allows the refusal title phrase only in the raw body and the message builder', () => {
    const hits = productionFiles(SRC)
      .filter(file => stripComments(readFileSync(file, 'utf8')).includes('Could not open'))
      .map(relative)
      .filter(file => !ALLOWED.has(file))
    expect(hits).toEqual([])
  })

  it('guards the guard: the panel and its sheet exist, and every exception names a real file', () => {
    for (const [file, reason] of ALLOWED) {
      expect(existsSync(join(SRC, file)), file).toBe(true)
      expect(reason).not.toBe('')
    }
    expect(existsSync(join(SRC, PANEL))).toBe(true)
    expect(existsSync(join(SRC, 'components/shared/FailurePanel.css'))).toBe(true)
  })
})
