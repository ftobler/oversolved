// The dev-only gallery for the brand study (design/brand): its README and the
// study page as exported by the design tool.
import { useMemo } from 'react'
import { Markdown, StudyFrame, StudyShell } from '@/pages/designStudy/StudyShell'
import { brandDocument, brandReadme, previewSize, studyBase, studyHtml } from './brandFiles'

const OVERVIEW = 'overview'
const STUDY = 'study'

function StudyPage() {
  const srcDoc = useMemo(() => brandDocument(studyHtml, `${studyBase()}Brand.dc.html`), [])
  const { width, height } = previewSize(studyHtml)
  return <StudyFrame title="Brand study" srcDoc={srcDoc} width={width} height={height} />
}

export default function Brand() {
  return (
    <StudyShell
      title="Oversolved brand"
      items={[
        { key: OVERVIEW, label: 'Overview' },
        { key: STUDY, label: 'Brand study' },
      ]}
    >
      {(current) => (current === STUDY ? <StudyPage /> : <Markdown text={brandReadme} />)}
    </StudyShell>
  )
}
