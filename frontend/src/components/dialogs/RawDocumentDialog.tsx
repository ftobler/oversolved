// The read-only fallback for a document that failed validation: the field the
// loader refused, the raw text itself, and a raw export, so a file the app
// cannot open is still a file the user keeps. Plain and viewport-free. The body
// is shared with the assembly editor's inline refusal (RawDocumentView).
import Dialog from '@/components/dialogs/Dialog'
import RawDocumentView, {
  exportRawDocument, rawDocumentTitle,
} from '@/components/dialogs/RawDocumentView'
import type { DocLoadError } from '@/persistence/docSchema'
import './RawDocumentDialog.css'

export default function RawDocumentDialog({ failure, onClose }: { failure: DocLoadError | null; onClose: () => void }) {
  if (!failure) return null
  return (
    <Dialog
      isOpen
      title={rawDocumentTitle(failure)}
      icon="error_outline"
      onClose={onClose}
      onConfirm={onClose}
      confirmLabel="Close"
      showCancel={false}
      className="raw-document-dialog"
      extraAction={{
        label: 'Export raw',
        onClick: () => exportRawDocument(failure),
      }}
    >
      <RawDocumentView failure={failure} />
    </Dialog>
  )
}
