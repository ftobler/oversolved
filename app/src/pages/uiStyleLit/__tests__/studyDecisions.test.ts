// The study reads as one spec: where it once drew several versions of a thing,
// only the version the user picked stays, and the rejected ones live in
// RECONCILE.md "Decided" alone. These read the study from disk and pin both
// halves of that: no card captions a rejected version, and no preview leans on
// a class whose rule went away with one.
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const COMPONENTS = join(__dirname, '..', '..', '..', '..', '..', 'design', 'ui-style-lit', 'components')
const BUNDLE = readFileSync(join(COMPONENTS, 'bundle.css'), 'utf8')

const cards = readdirSync(COMPONENTS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)

function cardFile(card: string, file: string): string {
  const path = join(COMPONENTS, card, file)
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}

function usedClasses(html: string): string[] {
  const names = [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1].split(/\s+/))
  return [...new Set(names)].filter((name) => name.startsWith('os-'))
}

// Comments are dropped first: a class a comment still names has no rule.
function styledClasses(css: string): Set<string> {
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '')
  return new Set([...rules.matchAll(/\.(os-[\w-]+)/g)].map((m) => m[1]))
}

describe('the study shows only the chosen versions', () => {
  it('finds the cards', () => {
    expect(cards.length).toBeGreaterThan(10)
  })

  it.each(cards)('%s carries no chosen or not chosen caption', (card) => {
    for (const file of ['preview.html', 'README.md']) {
      expect(cardFile(card, file)).not.toMatch(/CHOSEN|not chosen/)
    }
  })

  it.each(cards)('%s uses only classes that have a rule', (card) => {
    const html = cardFile(card, 'preview.html')
    const own = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n')
    const styled = styledClasses(`${BUNDLE}\n${own}`)
    expect(usedClasses(html).filter((name) => !styled.has(name))).toEqual([])
  })
})
