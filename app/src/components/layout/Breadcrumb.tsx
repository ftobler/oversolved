import { useState } from 'react'
import type { MouseEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { confirmDiscardUnsavedChanges } from '@/stores/unsavedChangesStore'
import { useWorkspaceName } from '@/hooks/useWorkspaceName'
import { Icon } from '@/components/shared/Icon'
import RenameDialog from '@/components/dialogs/RenameDialog'
import renameIcon from '@/assets/icons/rename.svg'

interface BreadcrumbProps {
  // The open document's crumb. Omitted on the library and workspace levels,
  // where the trail ends at the workspace it is on.
  docName?: string | null
  // What to show while the document has no name yet. The rename still compares
  // against the real docName, so confirming the placeholder is not a rename.
  fallbackName?: string
  // Renaming the open document; resolves false when the rename was refused.
  // Present only with docName: the rename button sits right after the name it
  // changes, between the trail and the editor's undo.
  onRename?: (name: string) => Promise<boolean>
}

// The one title surface: `<workspace> / <document>`, one segment per route
// level below the library. It derives its own ancestor from the route rather
// than taking it as a prop, so the editors hand it nothing but their document
// name and the pages above hand it nothing at all.
//
// There is no crumb for the library itself: it would be the same word on every
// route, saying nothing about where you are, and the burger already goes there.
// So the trail starts at the workspace and disappears entirely above it.
//
// The workspace link leaves through the unsaved-changes guard, exactly as the
// burger and the Docs link do: the trail is the only way out of an editor now
// that the workspace tree no longer rides in its sidebar.
export default function Breadcrumb({ docName, fallbackName, onRename }: BreadcrumbProps) {
  const { workspaceId } = useParams<{ workspaceId?: string }>()
  const workspaceName = useWorkspaceName(workspaceId)
  const navigate = useNavigate()
  const [renaming, setRenaming] = useState(false)

  // Navigates to the route, not the anchor's rendered href: that carries the
  // router basename, which navigate() would prefix a second time.
  const workspaceRoute = `/workspaces/${workspaceId}`
  const guardLink = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!confirmDiscardUnsavedChanges(() => navigate(workspaceRoute))) {
      e.preventDefault()
    }
  }

  // The dialog already refuses an empty name. An unchanged one closes without
  // a rename; a refused one keeps the dialog and the typed name, so the user
  // can correct it instead of typing it again.
  const confirmRename = async (name: string) => {
    if (name === docName || !onRename) {
      setRenaming(false)
      return
    }
    if (await onRename(name)) setRenaming(false)
  }

  // The workspace crumb is a link only when something sits below it. On the
  // workspace's own page it is where you already are, so it is plain text,
  // the same rule the burger follows on the overview.
  //
  // An editor is open whenever docName was passed at all, `null` included: a
  // document that has not got a name yet still occupies the last crumb, which
  // is what fallbackName is for. The pages above pass nothing and get no crumb.
  const hasDoc = docName !== undefined
  const shownName = docName || fallbackName

  // Above a workspace there is nothing left to name, so the header gets no
  // trail at all rather than an empty nav landmark.
  if (!workspaceId) return null

  // The workspace's name is read asynchronously, so on a cold route it is not
  // known at first paint. The crumb shows a muted ellipsis until it lands and
  // never the raw id: a uuid is not something to read in the most prominent
  // line of the app. The id stays in the crumb's title, which is not visible
  // text, so a corrupt row is still debuggable by hovering it.
  const crumbLabel = workspaceName ?? (
    <span className="breadcrumb-placeholder">…</span>
  )
  const crumbTitle = workspaceName ?? workspaceId

  return (
    <>
      <nav className="breadcrumb" aria-label="Breadcrumb">
        {hasDoc ? (
          <Link
            to={workspaceRoute}
            className="breadcrumb-crumb"
            onClick={guardLink}
            title={crumbTitle}
          >
            {crumbLabel}
          </Link>
        ) : (
          <span className="breadcrumb-current" aria-current="page" title={crumbTitle}>
            {crumbLabel}
          </span>
        )}

        {hasDoc && (
          <>
            <span className="breadcrumb-sep" aria-hidden="true">/</span>
            <span className="breadcrumb-current" aria-current="page" title={shownName}>
              {shownName}
            </span>
          </>
        )}
      </nav>

      {hasDoc && onRename && (
        <>
          <button
            type="button"
            className="toolbar-btn breadcrumb-rename"
            aria-label="Rename document"
            title="Rename document"
            onClick={() => setRenaming(true)}
          >
            <Icon src={renameIcon} />
          </button>
          <RenameDialog
            isOpen={renaming}
            title="Rename Document"
            currentName={docName ?? ''}
            onRename={name => { void confirmRename(name) }}
            onCancel={() => setRenaming(false)}
          />
        </>
      )}
    </>
  )
}
