// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { DownloadBugReportSink, bugReportFilename, formatBugReportMarkdown } from '@/adapters/telemetry'

describe('telemetry adapter', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  describe('download sink', () => {
    let clickSpy: ReturnType<typeof vi.fn>
    let anchor: { href: string; download: string; click: ReturnType<typeof vi.fn> }
    let blobs: { parts: unknown[]; options?: BlobPropertyBag }[]

    beforeEach(() => {
      clickSpy = vi.fn()
      anchor = { href: '', download: '', click: clickSpy }
      blobs = []
      vi.stubGlobal('URL', {
        createObjectURL: vi.fn(() => 'blob:fake'),
        revokeObjectURL: vi.fn(),
      })
      vi.stubGlobal('Blob', class {
        constructor(parts: unknown[], options?: BlobPropertyBag) {
          blobs.push({ parts, options })
        }
      })
      vi.spyOn(document, 'createElement').mockReturnValue(anchor as unknown as HTMLAnchorElement)
    })

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    // The "instead of the network" half is the point, not incidental: there is
    // nowhere to POST a report to, so a sink that quietly tried would fail in a
    // way the user never sees.
    it('renders the report to a .md download instead of hitting the network', async () => {
      const fetchMock = vi.fn()
      vi.stubGlobal('fetch', fetchMock)

      await new DownloadBugReportSink().send({ title: 'boom', description: 'it broke' })

      expect(clickSpy).toHaveBeenCalledTimes(1)
      expect(fetchMock).not.toHaveBeenCalled()
      expect(anchor.download).toMatch(/^\d{8}_\d{4}_boom\.md$/)
      expect(blobs).toHaveLength(1)
      expect(blobs[0].options?.type).toBe('text/markdown')
      expect(blobs[0].parts[0]).toContain('# boom')
    })

    // The name is what a maintainer sorts and searches by before opening
    // anything, so the date leads and the user's own words follow.
    it('names the file by local date, then time, then the report title', () => {
      const at = new Date(2026, 8, 2, 7, 5)
      expect(bugReportFilename({ title: 'Fillet crashes on edge' }, at))
        .toBe('20260902_0705_Fillet_crashes_on_edge.md')
    })

    it('collapses punctuation and falls back when the title carries no words', () => {
      const at = new Date(2026, 11, 31, 23, 59)
      expect(bugReportFilename({ title: '  Extrude: "half" depth?! ' }, at))
        .toBe('20261231_2359_Extrude_half_depth.md')
      expect(bugReportFilename({ title: '???' }, at)).toBe('20261231_2359_bug_report.md')
      expect(bugReportFilename({}, at)).toBe('20261231_2359_bug_report.md')
    })

    it('keeps a long title from running away with the filename', () => {
      const at = new Date(2026, 0, 1, 0, 0)
      const name = bugReportFilename({ title: 'word '.repeat(40) }, at)
      expect(name.length).toBeLessThanOrEqual('20260101_0000_'.length + 60 + '.md'.length)
      expect(name.endsWith('_.md')).toBe(false)
    })
  })

  describe('markdown formatting', () => {
    it('puts the title in a heading and the description as prose', () => {
      const md = formatBugReportMarkdown({ title: 'boom', description: 'it broke' })
      expect(md).toBe('# boom\n\nit broke\n')
    })

    it('falls back to a generic heading when the title is blank', () => {
      expect(formatBugReportMarkdown({ title: '   ' })).toBe('# Bug report\n')
    })

    it('fences the document and selection attachments as JSON', () => {
      const md = formatBugReportMarkdown({
        title: 'boom',
        doc: { kind: 'part' },
        selection: ['edge-1', 'edge-2'],
      })
      expect(md).toContain('## Document\n\n```json\n{\n  "kind": "part"\n}\n```')
      expect(md).toContain('## Selection (2 items)')
      expect(md).toContain('"edge-1"')
    })

    it('renders no Document section when the report carries no document', () => {
      expect(formatBugReportMarkdown({ title: 'boom' })).not.toContain('## Document')
    })

    it('lists history entries by label with the mutation fenced under each', () => {
      const md = formatBugReportMarkdown({
        title: 'boom',
        history: [
          { mutation: { op: 'add' }, label: 'Add sketch' },
          { mutation: { op: 'del' }, label: 'Delete face' },
        ],
      })
      expect(md).toContain('## Edit history (2 items)')
      expect(md).toContain('1. Add sketch\n\n```json\n{\n  "op": "add"\n}\n```')
      expect(md).toContain('2. Delete face')
    })

    // A history entry the panel could not shape (no label, or not an object at
    // all) still has to land, numbered, rather than vanish from the report.
    it('numbers an unlabeled history entry and fences the raw entry as its mutation', () => {
      const md = formatBugReportMarkdown({ title: 'boom', history: [{ op: 'add' }, 'oops'] })
      expect(md).toContain('1. Entry 1\n\n```json\n{\n  "op": "add"\n}\n```')
      expect(md).toContain('2. Entry 2\n\n```json\n"oops"\n```')
    })

    // A selection that is not an array is still shown, just without a count.
    it('renders a shapeless selection without a count', () => {
      const md = formatBugReportMarkdown({ title: 'boom', selection: { face: 'f1' } })
      expect(md).toContain('## Selection\n\n```json\n{\n  "face": "f1"\n}\n```')
      expect(md).not.toContain('## Selection (')
    })

    // Likewise a history that is not an array goes down whole, untitled by count.
    it('renders a shapeless history as one fenced block', () => {
      const md = formatBugReportMarkdown({ title: 'boom', history: 'raw log' })
      expect(md).toContain('## Edit history\n\n```json\n"raw log"\n```')
      expect(md).not.toContain('## Edit history (')
    })

    it('keeps unknown attachments instead of dropping them', () => {
      const md = formatBugReportMarkdown({ title: 'boom', viewport: { zoom: 2 } })
      expect(md).toContain('## viewport')
      expect(md).toContain('"zoom": 2')
    })

    it('renders one section per selection set and links the description tokens to them', () => {
      const md = formatBugReportMarkdown({
        title: 'boom',
        description: 'see #before and #missing',
        rollback: 5,
        selectionSets: [{
          name: 'before',
          picks: [
            { query: 'q1', label: 'Face of extrude1', rollback: 5, barFeatureId: 'fi1', barFeatureLabel: 'fillet 1', editingFeatureId: null },
            { query: 'q2', label: 'Edge of extrude1', rollback: 3, barFeatureId: null, editingFeatureId: null },
          ],
        }],
      })
      expect(md).toContain('see [#before](#selection-set-before) and #missing')
      expect(md).toContain('<h2 id="selection-set-before">Selection set: before</h2>')
      expect(md).toContain('2 picks')
      expect(md).not.toContain('<a id=')
      expect(md).toContain('- Face of extrude1 - picked after fillet 1')
      expect(md).toContain('- Edge of extrude1 - picked with the bar at 3')
      expect(md).toContain('## Rollback\n\nBar position: 5')
      expect(md).not.toContain('[#missing]')
    })

    it('says by label which feature was being edited during a pick', () => {
      const pick = {
        query: 'q1', label: 'Face of extrude 1', rollback: 3,
        barFeatureId: 'ex1', barFeatureLabel: 'extrude 1',
        editingFeatureId: 'sk2', editingFeatureLabel: 'sketch 2',
      }
      const md = formatBugReportMarkdown({
        title: 'boom',
        selectionSets: [{ name: 'one', picks: [pick, { ...pick, barFeatureId: null, barFeatureLabel: null }] }],
      })
      expect(md).toContain('- Face of extrude 1 - picked while editing sketch 2, after extrude 1\n')
      expect(md).toContain('- Face of extrude 1 - picked while editing sketch 2, with the bar at 3\n')
    })

    it('writes the whole context as sentences above its JSON', () => {
      const context = {
        editing: { id: 'ex1', label: 'extrude 1' },
        tool: 'line',
        pickField: { id: 'ex1', label: 'extrude 1', field: 'sketch' },
        camera: {
          position: [10.00049, 20, 30], target: [0, 0, 0], up: [0, 1, 0],
          zoom: 2.5, projection: 'parallel', width: 800, height: 600,
        },
        sectionView: true,
        constraintSymbols: false,
      }
      expect(formatBugReportMarkdown({ title: 'boom', context })).toBe([
        '# boom',
        '## Context',
        'Editing extrude 1, line tool active.',
        'Picking for the sketch field of extrude 1.',
        'Camera at (10, 20, 30), looking at (0, 0, 0), up (0, 1, 0), zoom 2.5, parallel projection, viewport 800 x 600.',
        'Section view on. Constraint symbols hidden.',
        '```json\n' + JSON.stringify(context, null, 2) + '\n```',
      ].join('\n\n') + '\n')
    })

    it('leaves out of the context text what the editor does not have', () => {
      const lines = (context: object) =>
        formatBugReportMarkdown({ title: 'boom', context }).split('```json')[0].trim().split('\n\n').slice(2)
      expect(lines({ editing: null, tool: null, pickField: null })).toEqual(['Nothing being edited, no tool active.'])
      expect(lines({ editing: { id: 'm1', label: "mate 'Hinge'" }, pickField: null, sectionView: false }))
        .toEqual(["Editing mate 'Hinge'.", 'Section view off.'])
      expect(lines({})).toEqual(['No editor was open.'])
    })

    it('puts the pick count on a normal line below the heading', () => {
      const md = formatBugReportMarkdown({
        title: 'boom',
        selectionSets: [{ name: 'one', picks: [{ query: 'q1', label: 'Face' }] }],
      })
      expect(md).toContain('<h2 id="selection-set-one">Selection set: one</h2>\n\n1 pick\n')
      expect(md).not.toContain('(1 pick)')
    })

    it('slugifies a Unicode set name into a stable heading id', () => {
      const md = formatBugReportMarkdown({
        title: 'boom',
        description: 'see #Gehäuse',
        selectionSets: [{ name: 'Gehäuse', picks: [] }],
      })
      expect(md).toContain('[#Gehäuse](#selection-set-gehäuse)')
      expect(md).toContain('<h2 id="selection-set-gehäuse">Selection set: Gehäuse</h2>')
      expect(md).toContain('0 picks')
    })

    // Two names can slug alike; the link must still land on the heading whose
    // name it wrote, not on whichever set happens to share the slug.
    it('keeps colliding set names on distinct heading ids', () => {
      const md = formatBugReportMarkdown({
        title: 'boom',
        description: 'see #Foo and #foo',
        selectionSets: [
          { name: 'Foo', picks: [] },
          { name: 'foo', picks: [] },
        ],
      })
      expect(md).toContain('[#Foo](#selection-set-foo)')
      expect(md).toContain('[#foo](#selection-set-foo-2)')
      expect(md).toContain('<h2 id="selection-set-foo">Selection set: Foo</h2>')
      expect(md).toContain('<h2 id="selection-set-foo-2">Selection set: foo</h2>')
    })

    // The report is read on GitHub, so the free-text token's CommonMark is
    // pinned: the link text escapes its inner brackets and the heading keeps
    // the name as typed.
    it('renders a free-text set name as one explicit escaped link', () => {
      const md = formatBugReportMarkdown({
        title: 'boom',
        description: 'see #[set 1]',
        selectionSets: [{ name: 'set 1', picks: [] }],
      })
      expect(md).toBe([
        '# boom',
        '',
        'see [#\\[set 1\\]](#selection-set-set-1)',
        '',
        '<h2 id="selection-set-set-1">Selection set: set 1</h2>',
        '',
        '0 picks',
        '',
        '```json',
        '{',
        '  "name": "set 1",',
        '  "picks": []',
        '}',
        '```',
        '',
      ].join('\n'))
    })

    // A free-text name must not inject a tag, a comment or an entity into the
    // link text of the report a maintainer opens.
    it('escapes markup in a free-text link text', () => {
      const md = formatBugReportMarkdown({
        title: 'boom',
        description: 'see #[a <b> & c]',
        selectionSets: [{ name: 'a <b> & c', picks: [] }],
      })
      expect(md).toBe([
        '# boom',
        '',
        'see [#\\[a &lt;b&gt; &amp; c\\]](#selection-set-a-b-c)',
        '',
        '<h2 id="selection-set-a-b-c">Selection set: a &lt;b&gt; &amp; c</h2>',
        '',
        '0 picks',
        '',
        '```json',
        '{',
        '  "name": "a <b> & c",',
        '  "picks": []',
        '}',
        '```',
        '',
      ].join('\n'))
    })

    it('keeps a shapeless selectionSets attachment rather than dropping it', () => {
      const md = formatBugReportMarkdown({ title: 'boom', selectionSets: 'raw' })
      expect(md).toContain('## Selection sets\n\n```json\n"raw"\n```')
    })
  })
})
