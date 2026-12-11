// One channel for a rejected user action: the toast (ToastContext).
//
// This is the step-4 guard from feature/rejection-toast.md, kept as a source
// scan because the thing that rots is a new call site growing a second look:
// a top banner, a blocking modal for a refusal, or a raw severity string that
// bypasses the named `reject`/`warn`/`info`/`succeed` vocabulary.
//
// The inventory the plan asked for (one line per event, one channel) is the
// end state this scan pins: every migrated site now rejects through the toast,
// so the allow list of exceptions is empty. Adding an exception is the review
// question, not a routine edit.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { productionFiles, stripComments } from '@/testing/sourceScan'

const SRC = join(__dirname, '..')
const FILES = productionFiles(SRC)

function violations(test: (line: string) => boolean): string[] {
  const found: string[] = []
  for (const file of FILES) {
    const text = stripComments(readFileSync(file, 'utf8'))
    text.split('\n').forEach((line, index) => {
      if (test(line)) found.push(`${file.replace(SRC, 'src/')}:${index + 1}`)
    })
  }
  return found
}

describe('one rejection surface', () => {
  it('has no ErrorBanner left (deleted, not merely unused)', () => {
    expect(existsSync(join(SRC, 'components/shared/ErrorBanner.tsx'))).toBe(false)
    expect(existsSync(join(SRC, 'components/shared/ErrorBanner.css'))).toBe(false)
    const hits = violations(line => line.includes('ErrorBanner'))
    expect(hits).toEqual([])
  })

  it('never raises a blocking modal for a refusal (showMessage variant error)', () => {
    const hits: string[] = []
    for (const file of FILES) {
      const text = stripComments(readFileSync(file, 'utf8'))
      if (/showMessage\(\s*\{[\s\S]{0,400}?variant:\s*'error'/.test(text)) {
        hits.push(file.replace(SRC, 'src/'))
      }
    }
    expect(hits).toEqual([])
  })

  it('never passes a literal severity to the generic notify outside ToastContext', () => {
    // The named functions are the vocabulary; the generic stays as the escape
    // hatch for a caller that computes the severity at run time, which shows up
    // as a variable, not a literal.
    const hits = violations(line =>
      /\bnotify\(/.test(line) && /,\s*'(?:error|warning|success|info)'\s*\)/.test(line))
    expect(hits).toEqual([])
  })

  it('guards the guard: ToastContext still exports the named vocabulary', () => {
    const text = readFileSync(join(SRC, 'contexts/ToastContext.tsx'), 'utf8')
    for (const name of ['reject', 'warn', 'info', 'succeed']) {
      expect(text).toContain(`${name}: (message`)
    }
  })
})
