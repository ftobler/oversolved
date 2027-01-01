/* eslint-disable react-refresh/only-export-components -- the panel, the dialog
   wrapper and the scope vocabulary are deliberately one module: a second file
   would be a second place for a failure's look to live */
// The one fatal-failure surface. A document that cannot be read, an editor
// render throw and a viewport crash all land here, so the words, the icon, the
// hint and the actions cannot drift between them. A failure that has a place in
// the document (a feature that will not solve, an unsatisfiable mate, a dropped
// drawing primitive) is shown there instead; only a failure with no place in
// the document reaches this module (code_guideline.md, "Where a failure goes").
//
// The panel records its own crash report for a load refusal (`source: 'load'`).
// The two React scopes are recorded by their boundary, which is the only place
// that has the flush ordering and the component stack; they pass `report={false}`.
import { useEffect, type ReactNode } from 'react'
import { stringify as stringifyYaml } from 'yaml'
import Dialog from '@/components/dialogs/Dialog'
import RawDocumentView, { rawDocumentTitle } from '@/components/dialogs/RawDocumentView'
import { docLoadErrorMessage, type DocLoadError } from '@/persistence/docSchema'
import { recordCrashReport, type CrashSource } from '@/recovery/crashReports'
import { hotUpdateSummary, type HotUpdate } from '@/recovery/hotUpdates'
import { recoveryEditorSnapshot } from '@/recovery/autosave'
import { useFatalFailureStore } from '@/stores/fatalFailureStore'
import { downloadBlob } from '@/utils/core/downloadBlob'
import './FailurePanel.css'

export type FailureScope = 'document' | 'editor' | 'viewport'

/** The document download captured at catch time: after the failed subtree
 *  unmounts no editor is registered any more, so a later click cannot read it. */
export interface CapturedDownload {
  filename: string
  text: string
}

const SCOPE_SOURCE: Record<FailureScope, CrashSource> = {
  document: 'load',
  editor: 'boundary',
  viewport: 'viewport',
}

/** The fixed title of each scope. A document names itself when the store knows
 *  its name; the editors' label names which editor came down. */
export function failureTitle(scope: FailureScope, subject?: string, failure?: DocLoadError | null): string {
  if (scope === 'document') return failure ? rawDocumentTitle(failure) : 'The document could not be opened'
  if (scope === 'viewport') return 'The viewport hit an error'
  return `The ${subject ?? 'editor'} hit an error`
}

export interface FailurePanelProps {
  scope: FailureScope
  // Which editor came down ("part editor"); ignored by the other scopes.
  subject?: string
  // The thrown message or the loader's sentence. Mono, never retitled.
  detail?: string | null
  // A load refusal's structured report: the offending field and the raw text.
  failure?: DocLoadError | null
  // The live document captured at catch time, for the editor scope's download.
  download?: CapturedDownload | null
  // The catch's stack, carried into the crash report.
  stack?: string | null
  // The dev hot update this crash came after, when one landed under the open
  // editor. Dev builds only: it explains the crash and the full page reload.
  hotUpdate?: HotUpdate | null
  // The React boundary records for itself, because it is the only caller that
  // can flush the recovery journal before the failed subtree unmounts.
  report?: boolean
  // Overrides the scope's report source (the kernel gate is a worker trap).
  source?: CrashSource
  // The scope's one exit. The editor reloads the page, the viewport remounts
  // only its own subtree; the panel never decides which.
  onReload?: () => void
  // Document scope only: dismiss the dialog, and the way back to the library.
  onClose?: () => void
  onBack?: () => void
  // Document scope only: open the document anyway, dropping the features the
  // loader cannot read. The hint names what Proceed drops.
  onProceed?: () => void
  proceedHint?: string | null
  // The dialog wrapper carries the title in its header, so the body omits it.
  showTitle?: boolean
}

function FailureHint({ scope, download }: { scope: FailureScope; download: CapturedDownload | null }) {
  if (scope === 'document') {
    return <p className="failure-panel-hint">The document was not changed.</p>
  }
  return (
    <p className="failure-panel-hint">
      {download
        ? 'The unsaved edits were written to the recovery journal and are offered when the document reopens. A crash report was recorded locally.'
        : 'A crash report was recorded locally.'}
    </p>
  )
}

export default function FailurePanel({
  scope,
  subject,
  detail,
  failure,
  download = null,
  stack,
  hotUpdate = null,
  report,
  source,
  onReload,
  onClose,
  onBack,
  onProceed,
  proceedHint,
  showTitle = true,
}: FailurePanelProps) {
  const title = failureTitle(scope, subject, failure)
  const message = failure ? docLoadErrorMessage(failure) : (detail ?? title)
  const shouldReport = report ?? scope === 'document'

  // One report per mounted fatal. A remount of the same refusal reproduces the
  // same signature, which recordCrashReport already folds into one record.
  useEffect(() => {
    if (!shouldReport) return
    void recordCrashReport({ source: source ?? SCOPE_SOURCE[scope], message, stack: stack ?? null })
  }, [shouldReport, source, scope, message, stack])

  const actions: ReactNode[] = []
  if (scope === 'viewport' && onReload) {
    actions.push(
      <button key="reload" type="button" className="btn btn-primary" onClick={onReload}>
        Reload viewport
      </button>,
    )
  }
  if (scope === 'editor' && onReload) {
    actions.push(
      <button key="reload" type="button" className="btn btn-primary" onClick={onReload}>
        Reload editor
      </button>,
      <button
        key="download"
        type="button"
        className="btn btn-secondary"
        onClick={() => { if (download) downloadBlob(new Blob([download.text], { type: 'text/yaml' }), download.filename) }}
        disabled={download === null}
      >
        Download document
      </button>,
    )
  }
  if (scope === 'document' && onClose) {
    actions.push(
      <button key="close" type="button" className="btn btn-secondary" onClick={onClose}>
        Close
      </button>,
    )
  }
  if (onBack) {
    actions.push(
      <button
        key="back"
        type="button"
        className={scope === 'document' && !onProceed ? 'btn btn-primary' : 'btn btn-secondary'}
        onClick={onBack}
      >
        Back to documents
      </button>,
    )
  }
  if (onProceed) {
    actions.push(
      <button key="proceed" type="button" className="btn btn-primary" onClick={onProceed}>
        Proceed
      </button>,
    )
  }

  return (
    <div className={`failure-panel failure-panel-${scope}`} role="alert">
      <div className="failure-panel-body">
        <div className="failure-panel-head">
          <span className="material-icons-outlined failure-panel-icon">error_outline</span>
          {showTitle && <h2 className="failure-panel-title">{title}</h2>}
        </div>
        {/* The document title already names the document; the detail is the
            loader's field line, which RawDocumentView states with the raw text. */}
        {detail && !failure && <p className="failure-panel-detail">{detail}</p>}
        {failure && <RawDocumentView failure={failure} />}
        {hotUpdate && scope !== 'viewport' && (
          <p className="failure-panel-dev">
            {`The dev server swapped code under the open editor; reload the page. Changed ${hotUpdateSummary(hotUpdate)}.`}
          </p>
        )}
        <FailureHint scope={scope} download={download} />
        {proceedHint && <p className="failure-panel-hint">{proceedHint}</p>}
        {actions.length > 0 && <div className="failure-panel-actions">{actions}</div>}
      </div>
    </div>
  )
}

const ignoreClose = (): void => {}

/**
 * The dialog presentation of the panel. The Dialog owns the frame, the icon
 * and the title; the panel owns the body, the hint and the actions. A caller
 * that passes no `onClose` gets a sealed dialog: a fatal with no document to
 * return to must not dismiss into an empty shell.
 */
export function FailureDialog(props: FailurePanelProps) {
  const title = failureTitle(props.scope, props.subject, props.failure)
  return (
    <Dialog
      isOpen
      title={title}
      icon="error_outline"
      onClose={props.onClose ?? ignoreClose}
      showClose={props.onClose !== undefined}
      className="failure-dialog"
    >
      <FailurePanel {...props} showTitle={false} />
    </Dialog>
  )
}

/**
 * The shell's subscription to failures that never enter a render: a kernel
 * trap, a window error, an unhandled rejection. The recovery layer has already
 * flushed the journal and written the report, so the panel only presents; its
 * reload is the whole page, because there is no subtree that React can remount
 * on behalf of a worker.
 */
export function KernelFailureDialog() {
  const failure = useFatalFailureStore(s => s.failure)
  if (!failure) return null
  const facts = recoveryEditorSnapshot()
  const download: CapturedDownload | null = facts?.doc
    ? {
        filename: `${facts.docName.trim() || facts.docId || 'document'}.yaml`,
        text: stringifyYaml(facts.doc),
      }
    : null
  return (
    <FailureDialog
      scope="editor"
      subject="editor"
      detail={failure.message}
      download={download}
      report={false}
      onReload={() => window.location.reload()}
    />
  )
}
