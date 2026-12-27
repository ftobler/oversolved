// The dev-only gallery for the "Oversolved Lit" UI style study
// (design/ui-style-lit). Each study preview draws in its own iframe with the
// study's tokens and component sheet, beside the component's README, so the
// fine print and the picture are read together.
import { useMemo, type CSSProperties } from 'react'
import { Markdown, StudyFrame, StudyShell, type StudyNavItem } from '@/pages/designStudy/StudyShell'
import { overviewReadme, parseTokens, previewDocument, reconcileSheet, studyCards, tokensCss, type StudyCard } from './studyFiles'

const OVERVIEW = 'overview'
const RECONCILE = 'reconcile'
const TOKENS = 'tokens'

// A token value is drawn as a swatch when the browser can paint it as a
// colour; var() references resolve against the token values set on the table.
function looksLikeColor(value: string): boolean {
  return /^(#|rgba?\(|var\(--)/.test(value)
}

function TokenTable() {
  const tokens = useMemo(() => parseTokens(tokensCss), [])
  const style = useMemo(() => {
    const vars: Record<string, string> = {}
    for (const t of tokens) vars[t.name] = t.value
    return vars as CSSProperties
  }, [tokens])
  return (
    <table className="dl-tokens" style={style}>
      <thead>
        <tr><th /><th>Token</th><th>Value</th><th>Note</th></tr>
      </thead>
      <tbody>
        {tokens.map((t) => (
          <tr key={t.name}>
            <td>{looksLikeColor(t.value) && <span className="dl-swatch" style={{ background: `var(${t.name})` }} />}</td>
            <td><code>{t.name}</code></td>
            <td><code>{t.value}</code></td>
            <td>{t.note}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function CardView({ card }: { card: StudyCard }) {
  const srcDoc = useMemo(() => previewDocument(card.html), [card.html])
  return (
    <section className="dl-card">
      <header className="dl-card-head">
        <h2>{card.name}</h2>
        <span>{card.group}{card.subtitle && ` · ${card.subtitle}`}</span>
      </header>
      <StudyFrame title={`${card.name} preview`} srcDoc={srcDoc} height={card.height} width={card.width} />
      {card.readme && <Markdown text={card.readme} />}
    </section>
  )
}

export default function UiStyleLit() {
  const cards = useMemo(() => studyCards(), [])
  const items: StudyNavItem[] = [
    { key: OVERVIEW, label: 'Overview' },
    { key: RECONCILE, label: 'Reconcile' },
    { key: TOKENS, label: 'Tokens' },
    ...cards.map((c) => ({ key: c.name, label: c.name, group: c.group })),
  ]
  return (
    <StudyShell title="Oversolved Lit" items={items}>
      {(current) => {
        if (current === OVERVIEW) return <Markdown text={overviewReadme} />
        if (current === RECONCILE) return <Markdown text={reconcileSheet} />
        if (current === TOKENS) return <TokenTable />
        const card = cards.find((c) => c.name === current)
        return card ? <CardView card={card} /> : null
      }}
    </StudyShell>
  )
}
