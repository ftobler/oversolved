import { describe, it, expect, beforeEach } from 'vitest'
import {
  acquireModalEscape, hasOpenModal, modalOwnsEscape, resetModalEscape,
} from '@/utils/core/modalEscape'

// The counter is the app's modal registry. Escape is one reader, the file-drop
// stand-down is the other, so the answer must stay exact while overlapping
// dialogs come and go.

describe('the modal registry', () => {
  beforeEach(() => resetModalEscape())

  it('reports no open modal while nothing claims the registry', () => {
    expect(hasOpenModal()).toBe(false)
    expect(modalOwnsEscape()).toBe(false)
  })

  it('stays open until the last of two overlapping claims releases', () => {
    const first = acquireModalEscape()
    const second = acquireModalEscape()
    expect(hasOpenModal()).toBe(true)

    first()
    expect(hasOpenModal()).toBe(true)

    second()
    expect(hasOpenModal()).toBe(false)
  })

  it('ignores a double release while another claim is held', () => {
    const release = acquireModalEscape()
    const held = acquireModalEscape()

    release()
    release()
    expect(hasOpenModal()).toBe(true)

    held()
    expect(hasOpenModal()).toBe(false)
  })

  it('clears every outstanding claim on reset', () => {
    acquireModalEscape()
    acquireModalEscape()

    resetModalEscape()

    expect(hasOpenModal()).toBe(false)
    expect(modalOwnsEscape()).toBe(false)
  })
})
