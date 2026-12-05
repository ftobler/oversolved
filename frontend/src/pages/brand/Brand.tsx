// The dev-only gallery for the brand study (design/brand): the study page as
// exported by the design tool, and the marks the app draws from it today,
// rendered by the real components so the comparison is the shipped code.
import { useMemo, useState } from 'react'
import { BrandLoadingMark, BrandMark } from '@/components/brand/BrandMark'
import { AppToday, Markdown, StudyFrame, StudyShell } from '@/pages/designStudy/StudyShell'
import { brandDocument, brandReadme, previewSize, studyBase, studyHtml } from './brandFiles'

const OVERVIEW = 'overview'
const STUDY = 'study'
const TODAY = 'today'

function StudyPage() {
  const srcDoc = useMemo(() => brandDocument(studyHtml, `${studyBase()}Brand.dc.html`), [])
  const { width, height } = previewSize(studyHtml)
  return <StudyFrame title="Brand study" srcDoc={srcDoc} width={width} height={height} />
}

function TodayPage() {
  const [progress, setProgress] = useState(0.5)
  return (
    <AppToday>
      <div className="dl-brand-grid">
        {/* The shutters run on the host's :hover, as the header logo's link
            does (BrandMark.css), so pointing at this figure plays them. */}
        <figure className="brand-mark-host" tabIndex={0}>
          <BrandMark className="dl-brand-mark" hover />
          <figcaption>Header logo, point to reveal (two shutters)</figcaption>
        </figure>
        <figure>
          <BrandLoadingMark className="dl-brand-mark" progress={progress} />
          <figcaption>
            Splash gauge, {Math.round(progress * 100)}%
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={progress}
              onChange={(e) => setProgress(Number(e.target.value))}
            />
          </figcaption>
        </figure>
        <figure className="dl-brand-tile">
          <img src={`${studyBase()}os-tile.svg`} alt="README tile" />
          <figcaption>README tile (os-tile.svg)</figcaption>
        </figure>
      </div>
    </AppToday>
  )
}

export default function Brand() {
  return (
    <StudyShell
      title="Oversolved brand"
      items={[
        { key: OVERVIEW, label: 'Overview' },
        { key: STUDY, label: 'Brand study' },
        { key: TODAY, label: 'App today', hasToday: true },
      ]}
    >
      {(current) => {
        if (current === STUDY) return <StudyPage />
        if (current === TODAY) return <TodayPage />
        return <Markdown text={brandReadme} />
      }}
    </StudyShell>
  )
}
