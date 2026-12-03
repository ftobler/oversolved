import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useLocation, Link } from 'react-router-dom'
import type { MouseEvent, ReactNode } from 'react'
import { confirmDiscardUnsavedChanges, useUnsavedChangesStore } from '@/stores/unsavedChangesStore'
import { useAboutDialogStore } from '@/stores/aboutDialogStore'
import { useBugReportStore } from '@/stores/bugReportStore'
import { editorState } from '@/stores/editorState'
import { isEditableTarget } from '@/hooks/commandRegistry'
import { modalOwnsEscape } from '@/utils/core/modalEscape'
import MessageDialog from '@/components/dialogs/MessageDialog'
import BugReportPanel from '@/components/bugReport/BugReportPanel'
import { BrandMark } from '@/components/brand/BrandMark'
import '@/components/layout/AppHeader.css'

// The copyright note rides on the logo's tooltip rather than a footer bar: it
// is a credit, not a control, and the editors need the vertical space.
// It names the product, not the holder, on purpose: this is branding, and the
// legal statement is LICENSE.md.
const COPYRIGHT = 'Copyright 2026 - Oversolved'

// Where the burger has nowhere to go, because this IS the workspace overview.
const OVERVIEW_PATHS = new Set(['/', '/workspaces'])

// The one app-wide titlebar: burger, logo, page title, and the always-available
// controls on the right (Docs, bug report, about). There is no account slot and never a
// place for one -- the app runs entirely in this browser tab, so there is no
// session to show, sign out of, or report as unavailable.
interface AppHeaderProps {
  // A plain page title, for pages outside the workspace hierarchy (Docs).
  title?: string
  // The workspace trail, for pages inside it. The two are exclusive: a page is
  // either somewhere in `Workspaces / <workspace> / <document>` or it is not.
  breadcrumb?: ReactNode
  children?: ReactNode
  rightContent?: ReactNode
  // The editors' document group carries file actions after Clone; the phone
  // rules that make room for them key on this, so a header without the group
  // keeps its wider breadcrumb caps.
  hasFileActions?: boolean
  // The part editor mounts the same panel inside its right overlay column, so
  // its toolbar turns the header mount off rather than rendering a second card.
  mountBugReport?: boolean
}

export default function AppHeader({
  title,
  breadcrumb,
  children,
  rightContent,
  hasFileActions = false,
  mountBugReport = true,
}: AppHeaderProps) {
  const navigate = useNavigate()
  const location = useLocation()
  const pendingCallback = useUnsavedChangesStore(s => s.pendingCallback)
  const dismissConfirm = useUnsavedChangesStore(s => s.dismissConfirm)
  const saveHandler = useUnsavedChangesStore(s => s.saveHandler)
  const [saving, setSaving] = useState(false)
  const [discarding, setDiscarding] = useState(false)

  const handleUnsavedConfirm = async () => {
    const cb = useUnsavedChangesStore.getState().pendingCallback
    if (!cb || discarding) return
    const handler = useUnsavedChangesStore.getState().discardHandler
    setDiscarding(true)
    try {
      if (handler) await handler()
      cb()
      dismissConfirm()
    } catch {
      // The discard failed: leave the dialog open with the user's choice still
      // available, the same as a failed Save & Exit. Proceeding would bring the
      // discarded edits back on the next open.
    } finally {
      setDiscarding(false)
    }
  }

  // Ctrl/Cmd+S and the dialog's "Save & Exit" run the editor's registered
  // handler, the same save the toolbar button runs. Dirty is the handler's to
  // clear: it alone knows whether an edit landed while the bytes were in
  // flight, so clearing it here on success would mark that edit saved.
  const handleSaveWorkspace = useCallback(async () => {
    const save = useUnsavedChangesStore.getState().saveHandler
    if (!save || saving) return false
    setSaving(true)
    try {
      return await save()
    } finally {
      setSaving(false)
    }
  }, [saving])

  // The header's own hotkey, so a global save works without the toolbar. It
  // defers to the same guards the command dispatcher uses: a text field owns
  // its key, and an open dialog (including the unsaved-changes one) owns it.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 's') return
      if (isEditableTarget(e) || modalOwnsEscape()) return
      if (!useUnsavedChangesStore.getState().saveHandler) return
      e.preventDefault()
      void handleSaveWorkspace()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [handleSaveWorkspace])

  // The third way out of the unsaved-changes dialog: write the document, then
  // do what the user was trying to do. A save that fails holds the dialog open
  // -- proceeding anyway would drop the very edits the save was meant to keep;
  // the editor's own error banner says why it failed.
  const handleSaveAndExit = async () => {
    const cb = useUnsavedChangesStore.getState().pendingCallback
    if (!cb || saving || discarding) return
    const saved = await handleSaveWorkspace()
    if (!saved) return
    cb()
    dismissConfirm()
  }

  // The header is the only in-app way out of the part editor, and react-router's
  // client-side Links bypass the browser's beforeunload prompt. Cancel the click
  // when the user backs out of discarding unsaved edits so the Link does not
  // navigate.
  //
  // The deferred navigation takes the Link's route, never its rendered href:
  // the href carries the router basename, and navigate() would prefix it again,
  // landing on an unmatched blank page under a non-root deploy base.
  const guardLink = (to: string) => (e: MouseEvent) => {
    if (!confirmDiscardUnsavedChanges(() => navigate(to))) {
      e.preventDefault()
    }
  }

  // On the documents overview the burger points at the page it is already on,
  // so it opens the about notice instead of navigating nowhere.
  const isOverview = OVERVIEW_PATHS.has(location.pathname)

  const handleBurger = (e: MouseEvent) => {
    if (!isOverview) {
      guardLink('/workspaces')(e)
      return
    }
    e.preventDefault()
    useAboutDialogStore.getState().openAbout()
  }

  return (
    <>
    <header className={`app-header${hasFileActions ? ' has-file-actions' : ''}`}>
      <div className="app-header-left">
        <Link
          to="/workspaces"
          className="toolbar-btn burger"
          title={isOverview ? 'About Oversolved' : 'Workspaces'}
          onClick={handleBurger}
        >
          <span className="material-icons-outlined">menu</span>
        </Link>
        <Link
          to="/"
          className="logo brand-mark-host"
          title={COPYRIGHT}
          aria-label="Oversolved"
          onClick={guardLink('/')}
        >
          <BrandMark className="logo-mark" hover />
        </Link>
        {breadcrumb}
        {title && <h2 className="doc-name">{title}</h2>}
        {children}
      </div>
      <div className="app-header-right">
        {/* No Save and no dirty state here: the editors' toolbar Save carries
            both. Off an editor the save handler is gone with the editor, so a
            button here could never be pressed; leaving is still guarded by the
            unsaved-changes dialog. Nor a sentence about durability: the one
            unsaved boundary is in memory, where no honest durability claim can
            be made; the stored library's durability is the disclaimer's
            subject, where it is true. */}
        {rightContent}
        {/* Docs is a navigation, not a dialog, so it is a Link -- but it leaves
            the editor the same way the burger does, hence the unsaved-changes
            guard. */}
        <Link
          to="/docs"
          className="toolbar-btn"
          aria-label="Docs"
          title="Docs"
          onClick={guardLink('/docs')}
        >
          <span className="material-icons-outlined">help_outline</span>
        </Link>
        <button
          className="toolbar-btn"
          aria-label="Report a bug"
          title="Report a bug"
          onClick={() => useBugReportStore.getState().openReport([...editorState.getState().normalSelection])}
        >
          <span className="material-icons-outlined">bug_report</span>
        </button>
        {/* The welcome notice on every page, not only through the overview
            burger. The octocat is inline because Material Icons has no brand
            marks and the icon generator draws only the app's own symbols. */}
        <button
          className="toolbar-btn about-btn"
          aria-label="About Oversolved"
          title="About Oversolved"
          onClick={() => useAboutDialogStore.getState().openAbout()}
        >
          <svg viewBox="0 0 16 16" width="20" height="20" fill="currentColor" aria-hidden="true">
            <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
          </svg>
        </button>
      </div>
    </header>

    {/* Save & Exit takes the confirm slot where an editor registered a save:
        it is the safe answer, and confirm is what Enter and the initial focus
        reach. Discarding is still one click away, just no longer the default.
        With no save handler (a page with nothing to save) the dialog keeps its
        original two-button shape. */}
    <MessageDialog
      isOpen={pendingCallback != null}
      title="Unsaved Changes"
      message="You have unsaved changes that will be lost. Leave without saving?"
      variant="error"
      onClose={dismissConfirm}
      onConfirm={saveHandler ? handleSaveAndExit : handleUnsavedConfirm}
      confirmLabel={saveHandler ? (saving ? 'Saving...' : 'Save & Exit') : (discarding ? 'Discarding...' : 'Discard')}
      extraAction={saveHandler ? { label: 'Discard', onClick: handleUnsavedConfirm, disabled: saving || discarding } : undefined}
      cancelLabel="Stay"
    />

    {mountBugReport && <BugReportPanel placement="header" canPick={false} />}
    </>
  )
}
