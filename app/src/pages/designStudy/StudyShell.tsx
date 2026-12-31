// The frame for the dev-only design gallery (/brand): a nav column of pages
// and a reading column. It reads its study straight from design/brand and
// draws it in an iframe, so the study's own styles never reach the app's page.
// It shows the study alone, never the app's own look. The selected page is the
// `c` query parameter, so a link or a reload lands on the same page.
import type { ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import './StudyShell.css'

export interface StudyNavItem {
  key: string
  label: string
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
        {items.map((item) => (
          <button
            key={item.key}
            type="button"
            className={item.key === current ? 'dl-nav-item active' : 'dl-nav-item'}
            onClick={() => setParams({ c: item.key })}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <main className="dl-main">{children(current)}</main>
    </div>
  )
}
