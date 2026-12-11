/* eslint-disable react-refresh/only-export-components -- the read-only view and
   the export helpers that serve it are deliberately one plain, non-HMR module */
// The read-only view of a refused document: the field the loader refused, the
// raw text itself, and the raw export that keeps a file the app cannot open.
// It is the raw body of the shared FailurePanel, so the document, editor and
// viewport scopes cannot drift in wording or in what they offer. Its styles are
// part of FailurePanel.css, the one fatal-failure sheet.
import { downloadBlob } from '@/utils/core/downloadBlob'
import { secureFilename, UNTITLED_DOC_NAME } from '@/workspace/secureFilename'
import type { DocLoadError } from '@/persistence/docSchema'
import '@/components/shared/FailurePanel.css'

/** The heading a refusal gets: named after the document when the store knows
 *  its name, generic otherwise. */
export function rawDocumentTitle(failure: DocLoadError): string {
  return failure.docName ? `Could not open "${failure.docName}"` : 'Could not open the document'
}

export function exportRawDocument(failure: DocLoadError): void {
  // A document name is arbitrary user text; the downloaded file name goes
  // through the same sanitizer every other export names files with.
  const rawFileName = `${secureFilename(failure.docName) || UNTITLED_DOC_NAME}.raw.yaml`
  downloadBlob(new Blob([failure.rawText ?? ''], { type: 'application/yaml' }), rawFileName)
}

export default function RawDocumentView({ failure }: { failure: DocLoadError }) {
  // A store-level load failure carries no bytes: there is nothing to show and
  // nothing to export, so the panel keeps its detail line instead of an empty
  // textarea.
  const hasRaw = failure.rawText !== undefined
  return (
    <>
      <p className="failure-raw-field">
        <code>{failure.field}</code>: {failure.message}
      </p>
      {hasRaw && (
        <>
          <p className="failure-raw-hint">
            The document is shown below read-only so its content is not lost.
          </p>
          <textarea
            className="failure-raw-text"
            readOnly
            value={failure.rawText ?? ''}
            spellCheck={false}
            aria-label="Raw document text"
          />
          <div className="failure-raw-actions">
            <button type="button" className="btn btn-secondary" onClick={() => exportRawDocument(failure)}>
              Export raw
            </button>
          </div>
        </>
      )}
    </>
  )
}
