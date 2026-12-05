// The frame both dev-only design galleries share (/brand and /ui-style-lit):
// a nav column of pages and a reading column. Each gallery reads its study
// straight from design/<study> and draws it in an iframe, so the study's own
// styles never reach the app's page; the app's current look is drawn beside it
// for comparison. The selected page is the `c` query parameter, so a link or a
// reload lands on the same page.
import type { ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import './StudyShell.css'

export interface StudyNavItem {
  key: string
  label: string
  // A heading printed above the first item of each group.
  group?: string
  // Marks a page that also draws the app's current look.
  hasToday?: boolean
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="dl-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown>
    </div>
  )
}

interface StudyFrameProps {
  title: string
  srcDoc: string
  height: number
  // The design tool's frame width, so a study lays out at the width it was
  // drawn for; null fills the column.
  width: number | null
}

export function StudyFrame({ title, srcDoc, height, width }: StudyFrameProps) {
  return (
    <>
      <div className="dl-label">Study</div>
      <iframe className="dl-frame" title={title} srcDoc={srcDoc} style={{ height, width: width ?? '100%' }} />
    </>
  )
}

export function AppToday({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="dl-label">App today</div>
      <div className="dl-today">{children}</div>
    </>
  )
}

interface StudyShellProps {
  title: string
  items: StudyNavItem[]
  children: (current: string) => ReactNode
}

export function StudyShell({ title, items, children }: StudyShellProps) {
  const [params, setParams] = useSearchParams()
  const current = params.get('c') ?? items[0]?.key ?? ''
  return (
    <div className="dl-page">
      <nav className="dl-nav">
        <div className="dl-nav-title">{title}</div>
        {items.map((item, i) => [
          item.group && item.group !== items[i - 1]?.group && (
            <div key={`g-${item.group}`} className="dl-nav-group">{item.group}</div>
          ),
          <button
            key={item.key}
            type="button"
            className={item.key === current ? 'dl-nav-item active' : 'dl-nav-item'}
            onClick={() => setParams({ c: item.key })}
          >
            {item.label}
            {item.hasToday && <span className="dl-nav-mark" title="Has an app-today comparison">●</span>}
          </button>,
        ])}
      </nav>
      <main className="dl-main">{children(current)}</main>
    </div>
  )
}
