// Both icon faces are requested at startup under the family names their
// @fontsource CSS declares, so `document.fonts.load` matches a real face.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { ICON_FONT_FAMILIES, preloadIconFonts } from '@/components/shared/iconFonts'

const require = createRequire(import.meta.url)

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('icon font preload', () => {
  it('names the families the self-hosted faces declare', () => {
    for (const [pkg, family] of [
      ['@fontsource/material-icons/index.css', ICON_FONT_FAMILIES[0]],
      ['@fontsource/material-icons-outlined/index.css', ICON_FONT_FAMILIES[1]],
    ]) {
      expect(readFileSync(require.resolve(pkg), 'utf8')).toContain(`font-family: '${family}';`)
    }
  })

  it('loads both faces', async () => {
    const load = vi.fn(async (_font: string) => [])
    vi.stubGlobal('document', { fonts: { load } })
    await preloadIconFonts()
    expect(load.mock.calls.map(call => call[0])).toEqual(
      ICON_FONT_FAMILIES.map(family => `24px "${family}"`),
    )
  })

  it('resolves at once without a FontFaceSet', async () => {
    vi.stubGlobal('document', {})
    await expect(preloadIconFonts()).resolves.toBeUndefined()
  })
})
