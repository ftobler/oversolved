// @vitest-environment node
// The shared undo/redo transcript. The same operations and expected labels run
// here against the TypeScript History and in doc-core's cargo test against the
// Rust port, so the two implementations cannot drift on the cap, the snapshot
// slot, preserveSnapshot or mark/rollbackTo.
//
// Regenerate while editing the transcript:
//   UPDATE_GENERATED=1 npx vitest run src/session/__tests__/historyTranscript.test.ts
import { describe, it, expect } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { History, type HistoryMark } from '@/session/History'

interface Operation {
  op: 'push' | 'pushSnapshot' | 'undo' | 'redo' | 'mark' | 'rollbackTo'
    | 'saveSnapshot' | 'clearSnapshot' | 'restoreSnapshot' | 'clear'
  label?: string
  doc?: string
  current?: string
  preserveSnapshot?: boolean
}

interface Expected {
  undo: string[]
  redo: string[]
  result: number | string | boolean | null
}

const FIXTURE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../doc-core/tests/fixtures/history_transcript.json',
)

const OPERATIONS: Operation[] = [
  { op: 'push', label: 'a', doc: 'a' },
  { op: 'push', label: 'b', doc: 'b' },
  { op: 'push', label: 'c', doc: 'c' },
  { op: 'undo', current: 'x' },
  { op: 'redo', current: 'y' },
  { op: 'mark' },
  { op: 'push', label: 'x', doc: 'x' },
  { op: 'push', label: 'y', doc: 'y' },
  { op: 'rollbackTo' },
  { op: 'saveSnapshot' },
  { op: 'push', label: 'd', doc: 'd' },
  { op: 'push', label: 'e', doc: 'e' },
  { op: 'restoreSnapshot' },
  { op: 'undo', current: 'f', preserveSnapshot: true },
  { op: 'restoreSnapshot' },
  { op: 'undo', current: 'g' },
  { op: 'restoreSnapshot' },
  { op: 'undo', current: 'h' },
  { op: 'pushSnapshot', label: 'z', doc: 'z' },
  { op: 'redo', current: 'i' },
  { op: 'clear' },
  { op: 'push', label: 'f', doc: 'f' },
  { op: 'saveSnapshot' },
  { op: 'clearSnapshot' },
  { op: 'restoreSnapshot' },
]

function run(cap: number, operations: Operation[]): Expected[] {
  const history = new History<string>({ cloneDoc: doc => doc, cap })
  let mark: HistoryMark<string> | null = null
  return operations.map((operation) => {
    let result: Expected['result'] = null
    switch (operation.op) {
      case 'push':
        result = history.push(operation.label!, operation.doc!)
        break
      case 'pushSnapshot':
        result = history.pushSnapshot(operation.label!, operation.doc!)
        break
      case 'undo':
        result = history.undo(operation.current!, { preserveSnapshot: operation.preserveSnapshot })
          ?.label ?? null
        break
      case 'redo':
        result = history.redo(operation.current!, { preserveSnapshot: operation.preserveSnapshot })
          ?.label ?? null
        break
      case 'mark':
        mark = history.mark()
        break
      case 'rollbackTo':
        history.rollbackTo(mark as HistoryMark<string>)
        break
      case 'saveSnapshot':
        history.saveSnapshot()
        break
      case 'clearSnapshot':
        history.clearSnapshot()
        break
      case 'restoreSnapshot':
        result = history.restoreSnapshot()
        break
      case 'clear':
        history.clear()
        break
    }
    return { undo: history.undoLabels(), redo: history.redoLabels(), result }
  })
}

describe('the shared history transcript', () => {
  const cap = 3
  const expected = run(cap, OPERATIONS)

  it('covers every operation the Rust port implements', () => {
    const ops = new Set(OPERATIONS.map(operation => operation.op))
    expect([...ops].sort()).toEqual([
      'clear', 'clearSnapshot', 'mark', 'push', 'pushSnapshot', 'redo',
      'restoreSnapshot', 'rollbackTo', 'saveSnapshot', 'undo',
    ])
  })

  it('matches the checked-in transcript', () => {
    const fixture = { cap, operations: OPERATIONS, expected }
    if (process.env.UPDATE_GENERATED === '1') {
      mkdirSync(path.dirname(FIXTURE), { recursive: true })
      writeFileSync(FIXTURE, `${JSON.stringify(fixture, null, 1)}\n`)
      return
    }
    expect(existsSync(FIXTURE), `missing ${FIXTURE}`).toBe(true)
    expect(JSON.parse(readFileSync(FIXTURE, 'utf8'))).toEqual(fixture)
  })
})
