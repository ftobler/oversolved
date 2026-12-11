/* eslint-disable react-refresh/only-export-components -- the read-only view and
   the export helpers that serve it are deliberately one plain, non-HMR module */
// The read-only view of a refused document: the field the loader refused, the
// raw text itself, and the raw export that keeps a file the app cannot open.
// Shared by the modal fallback and the assembly editor's terminal panel, so the
// two ways a refusal is shown cannot drift in wording or in what they offer.
import { downloadBlob } from '@/utils/core/downloadBlob'
import { secureFilename, UNTITLED_DOC_NAME } from '@/workspace/secureFilename'
import type { DocLoadError } from '@/persistence/docSchema'
import './RawDocumentDialog.css'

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
  return (
    <>
      <p className="raw-document-dialog-field">
        <code>{failure.field}</code>: {failure.message}
      </p>
      <p className="raw-document-dialog-hint">
        The document is shown below read-only so its content is not lost.
      </p>
      <textarea
        className="raw-document-dialog-text"
        readOnly
        value={failure.rawText ?? ''}
        spellCheck={false}
        aria-label="Raw document text"
      />
    </>
  )
}
