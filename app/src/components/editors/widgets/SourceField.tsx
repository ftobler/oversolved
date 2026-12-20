import { useEffect, useState } from 'react'
import { useWorkspaceSessionStore } from '@/stores/workspaceSessionStore'
import { useOptionalPartEditorCallbacks } from '@/contexts/PartEditorContext'
import type { SourceFieldWidgetProps } from './fieldTypes'

/** The derive card's source chip: the source's display name, its Relink picker
 *  and the shared open-in-new-tab action. The workspace entry supplies the
 *  display name; the feature label is only a fallback, never the raw doc id. */
export function SourceFieldWidget({ field, data, fid, featureLabel }: SourceFieldWidgetProps) {
  const callbacks = useOptionalPartEditorCallbacks()
  const session = useWorkspaceSessionStore(state => state.session)
  const sourceId = typeof data[field.key] === 'string' ? data[field.key] as string : ''
  const [resolved, setResolved] = useState<{ sourceId: string; name: string } | null>(null)

  useEffect(() => {
    let cancelled = false
    if (session === null || sourceId === '') return
    session.readEntry(sourceId)
      .then(entry => {
        if (!cancelled && typeof entry.name === 'string' && entry.name !== '') {
          setResolved({ sourceId, name: entry.name })
        }
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [session, sourceId])

  const entryName = resolved !== null && resolved.sourceId === sourceId ? resolved.name : null
  const shown = entryName
    ?? (featureLabel !== undefined && featureLabel.trim() !== '' ? featureLabel.trim() : 'the source part')

  return (
    <div className="feature-field-row">
      <span className="feature-field-label">{field.label}</span>
      <div className="derive-source-chip">
        <span className="feature-field-value derive-source-name">{shown}</span>
        <button
          type="button"
          className="feature-link-btn"
          disabled={callbacks?.onDeriveRelink === undefined}
          onClick={() => callbacks?.onDeriveRelink?.(fid)}
          title="Pick another source part"
        >
          Relink
        </button>
        <button
          type="button"
          className="feature-link-btn"
          disabled={sourceId === '' || callbacks?.onOpenDeriveSource === undefined}
          onClick={() => callbacks?.onOpenDeriveSource?.(fid, sourceId)}
          title="Open the source part in a new tab"
        >
          Open in new tab
        </button>
      </div>
    </div>
  )
}
