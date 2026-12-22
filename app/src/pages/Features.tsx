import { QUICK_DOCS, QUICK_DOC_GROUPS } from '@/registry/featureQuickDocs'
import '@/pages/Features.css'

/**
 * The /docs Features page: the same QUICK_DOCS entries the edit cards show in
 * their quick-doc tips, grouped by editor so one text serves both places.
 */
export default function Features() {
  return (
    <div className="features-page">
      <div className="features-content">
        <h1>Features</h1>
        <p>
          Quick reference for each feature and edit dialog. The same text opens
          when the pointer rests on the icon of an edit card.
        </p>
        {QUICK_DOC_GROUPS.map(group => {
          const entries = Object.entries(QUICK_DOCS).filter(([, doc]) => doc.category === group.id)
          if (entries.length === 0) return null
          return (
            <section key={group.id} className="features-group">
              <h2>{group.label}</h2>
              {entries.map(([kind, doc]) => (
                <article key={kind} id={`feature-${kind}`} className="feature-quick-doc-entry">
                  <h3>{doc.label}</h3>
                  <p>{doc.summary}</p>
                  <ol>
                    {doc.steps.map(step => <li key={step}>{step}</li>)}
                  </ol>
                  {doc.notes !== undefined && doc.notes.length > 0 && (
                    <ul>
                      {doc.notes.map(note => <li key={note}>{note}</li>)}
                    </ul>
                  )}
                </article>
              ))}
            </section>
          )
        })}
      </div>
    </div>
  )
}
