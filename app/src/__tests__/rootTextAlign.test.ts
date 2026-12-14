// @vitest-environment node
// #root no longer carries the Vite starter's global text-align: center, so
// pages and cards read left by inheritance and the local opt-outs that only
// existed to undo it are gone. Intentional centres (loading and drop overlays,
// badges, registry centre cells) keep their own declaration.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = join(__dirname, '..')
const read = (path: string) => readFileSync(join(SRC, path), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)
  expect(match, `${selector} rule`).not.toBeNull()
  return match![1]
}

describe('root text alignment', () => {
  it('does not centre every page from #root', () => {
    expect(rule(read('index.css'), '#root')).not.toMatch(/text-align/)
  })

  it('removes the local left-aligned opt-outs that only undid #root', () => {
    const cases: Array<[string, string]> = [
      ['components/layout/Glass.css', '.feature-field-label'],
      ['components/layout/CardHeader.css', '.card-header-title'],
      ['components/shared/VectorFieldRows.css', '.vector-field-caption'],
      ['components/dialogs/Dialog.css', '.dialog-component'],
      ['components/Viewport/SectionPanel.css', '.section-panel-body'],
      ['pages/Licenses.css', '.licenses-page'],
      ['pages/PartColorPopover.css', '.part-color-popover-title'],
      ['pages/Part.css', '.status-message'],
    ]
    for (const [path, selector] of cases) {
      expect(rule(read(path), selector), `${selector} in ${path}`).not.toMatch(/text-align/)
    }
    const workspace = read('pages/WorkspaceView.css')
    expect(workspace).not.toMatch(/\.workspace-layout\s*\{[^}]*text-align/)
    expect(workspace).not.toMatch(/index\.css centers/)
  })

  it('keeps the centres that are part of the control itself', () => {
    expect(rule(read('components/shared/DropOverlay.css'), '.drop-overlay-frame'))
      .toMatch(/text-align:\s*center/)
    expect(rule(read('components/dialogs/LoadingOverlay.css'), '.loading-message'))
      .toMatch(/text-align:\s*center/)
    expect(rule(read('components/dialogs/ExportDialog.css'), '.export-dialog-count'))
      .toMatch(/text-align:\s*center/)
    expect(rule(read('pages/Registry.css'), '.reg-cell-center'))
      .toMatch(/text-align:\s*center/)
  })
})
