import { Icon } from '@/components/shared/Icon'
import { quickDocFor } from '@/registry/featureQuickDocs'
import { useQuickDocStore } from '@/stores/quickDocStore'
import infoIcon from '@/assets/icons/info.svg'

/**
 * The edit card's info toggle. It renders only when the subject kind has a
 * quick doc, and toggles the one session-wide open bit in quickDocStore.
 */
export function QuickDocButton({ kind }: { kind: string }) {
  const open = useQuickDocStore(s => s.open)
  const toggle = useQuickDocStore(s => s.toggle)
  if (quickDocFor(kind) === undefined) return null
  return (
    <button
      type="button"
      className="feature-neutral-btn feature-info-btn"
      onClick={toggle}
      title="Quick doc"
      aria-label="Quick doc"
      aria-pressed={open}
    >
      <Icon src={infoIcon} />
    </button>
  )
}

/**
 * The neutral glass "About <kind>" card docked under the open edit card, after
 * its status card when one shows. It is ordinary flow content in the right
 * overlay stack, like StatusPanel, so it pushes the cards below down and
 * scrolls with the column instead of covering the form.
 */
export function QuickDocPanel({ kind }: { kind: string }) {
  const open = useQuickDocStore(s => s.open)
  const doc = quickDocFor(kind)
  if (!open || doc === undefined) return null
  return (
    <section
      className="glass-panel feature-quick-doc-panel"
      aria-label={`About ${doc.label}`}
      onClick={(event) => event.stopPropagation()}
    >
      <h2 className="feature-quick-doc-title">About {doc.label}</h2>
      <p className="feature-quick-doc-summary">{doc.summary}</p>
      <ol className="feature-quick-doc-steps">
        {doc.steps.map((step) => <li key={step}>{step}</li>)}
      </ol>
      {doc.notes !== undefined && doc.notes.length > 0 && (
        <ul className="feature-quick-doc-notes">
          {doc.notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      )}
    </section>
  )
}
