// Types into a `type="number"` box one key at a time, the way Chromium does.
// jsdom never sets `validity.badInput` and forgets text it cannot parse, so a
// half-typed number and an empty box look the same to it. This keeps the text
// the user would see beside the element and derives `value` and `badInput`
// from it, so a component is driven by what it gets in the browser.
//
// Two rules are assumed, not measured in a browser. How a trailing point reads
// ("1." as 1, or as bad input) is therefore a parameter, and a test of a number
// with a point runs under both. Writing a value equal to the one the box already
// reads is taken not to repaint its text, the less forgiving case.

import { fireEvent } from '@testing-library/react'

const COMPLETE_NUMBER = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i

/** How "1." reads: as the number before the point, or as '' with `badInput`. */
export type TrailingPoint = 'number' | 'badInput'
export const TRAILING_POINTS: readonly TrailingPoint[] = ['number', 'badInput']

interface VisibleText {
  text: string
  point: TrailingPoint
}

const visible = new WeakMap<HTMLInputElement, VisibleText>()

/** What `input.value` reads for a visible text; '' when it is not a number. */
function valueOf({ text, point }: VisibleText): string {
  if (!COMPLETE_NUMBER.test(text)) return ''
  if (!text.endsWith('.')) return text
  return point === 'number' ? text.slice(0, -1) : ''
}

function track(box: HTMLInputElement): VisibleText {
  const known = visible.get(box)
  if (known) return known
  const state: VisibleText = { text: box.value, point: 'number' }
  visible.set(box, state)
  // Wraps React's own instance property, so a write from React (or from the
  // component) replaces the visible text as it does on screen.
  const inner = Object.getOwnPropertyDescriptor(box, 'value')!
  Object.defineProperty(box, 'value', {
    configurable: true,
    get: () => inner.get!.call(box),
    set: (next: string) => {
      const written = String(next)
      if (written === '' || written !== valueOf(state)) state.text = written
      inner.set!.call(box, next)
    },
  })
  Object.defineProperty(box, 'validity', {
    configurable: true,
    get: () => ({ badInput: state.text !== '' && valueOf(state) === '' }),
  })
  return state
}

function enter(box: HTMLInputElement, text: string): void {
  const state = track(box)
  state.text = text
  // Sets the value past React's tracker, so React sees a change only if the
  // parsed value differs, exactly as for a native event.
  fireEvent.input(box, { target: { value: valueOf(state) } })
}

/** The text on screen, which for a lone "-" is not `box.value`. */
export function visibleText(box: HTMLInputElement): string {
  return track(box).text
}

/** Select everything in the box and type `keys` over it. Every key lands after
 *  whatever the box shows by then, so a rewritten text corrupts the rest. */
export function typeOver(box: HTMLInputElement, keys: string, point: TrailingPoint = 'number'): void {
  track(box).point = point
  Array.from(keys).forEach((key, i) => enter(box, i === 0 ? key : track(box).text + key))
}

export function backspace(box: HTMLInputElement): void {
  enter(box, track(box).text.slice(0, -1))
}

/** Select everything and delete it. */
export function clearBox(box: HTMLInputElement): void {
  enter(box, '')
}
