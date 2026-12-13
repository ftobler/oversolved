// The catch for a crashed editor body or viewport. It owns the part React can
// only do from a boundary: flush the recovery journal before the failed
// subtree's cleanup runs, capture the live document for a download, and record
// the local crash report with the component stack. The fallback itself is the
// shared FailurePanel, so a crash reads like every other fatal.
//
// The scope decides the severity. An editor throw takes the whole editor body
// down and the panel is a sealed dialog over the shell. A viewport throw only
// takes the 3D subtree: the tree, the undo history, save and the document
// panels do not need the renderer, so the panel is a strip and its reload
// remounts that subtree alone, never the page.
//
// One failure, one dialog. The first catch fills the presented failure and a
// later catch (React retrying a torn tree, an error from beyond the failed
// subtree) only records; it never rewrites the panel. A cascade then keeps one
// dialog with one live Reload button instead of a dialog that re-renders as the
// errors arrive, which is what made the reported Reload clicks time out.
//
// A catch after a dev hot update is told apart from a real bug: the update
// swapped code under a live tree, which can leave a mounted custom hook one
// update from React's "Should have a queue" throw. Those crashes are tagged in
// the report and reload the whole page, because remounting the subtree just
// re-enters the tree the swap tore.
//
// The flush reads the session through the recovery registry, never React
// state: at this point the failed tree's state is exactly what cannot be
// trusted, while the DocSession and its journal sink are plain objects that
// outlive the render.
import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react'
import { stringify as stringifyYaml } from 'yaml'
import { errorParts, recordCrashReport } from '@/recovery/crashReports'
import { flushRecoveryEditor, recoveryEditorSnapshot } from '@/recovery/autosave'
import { hotUpdateSummary, lastHotUpdate, type HotUpdate } from '@/recovery/hotUpdates'
import FailurePanel, { FailureDialog, type CapturedDownload } from '@/components/shared/FailurePanel'

interface EditorErrorBoundaryProps {
  children: ReactNode
  scope: 'editor' | 'viewport'
  // What the editor-scope dialog names as having come down ("part editor").
  subject?: string
}

// What the fallback presents, captured at the first catch only.
interface ShownFailure {
  message: string
  stack: string | null
  download: CapturedDownload | null
  // The dev hot update this catch came after, if one landed since the mount.
  hotUpdate: HotUpdate | null
}

interface EditorErrorBoundaryState {
  error: Error | null
  failure: ShownFailure | null
  // Bumped by a viewport reload so the recovered subtree is a fresh mount
  // rather than a reuse of the tree React kept from before the throw.
  generation: number
}

export default class EditorErrorBoundary extends Component<EditorErrorBoundaryProps, EditorErrorBoundaryState> {
  state: EditorErrorBoundaryState = { error: null, failure: null, generation: 0 }

  // The update already recorded when this boundary mounted. Code hot-swapped
  // before the mount was mounted fresh; only a later update can have swapped
  // code under a live tree, and the object identity says which.
  private readonly updateAtMount = lastHotUpdate()

  static getDerivedStateFromError(error: Error): Partial<EditorErrorBoundaryState> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const parts = errorParts(error)
    const hotUpdate = this.devHotUpdate()
    const stack = this.stackWith(parts.stack, info, hotUpdate)
    if (this.state.failure !== null) {
      // The dialog is already up: keep it and its one button, and put the later
      // error in the report log instead. The journal was flushed by the first
      // catch, and that report already carries the document.
      void recordCrashReport({ source: this.source(), message: parts.message, stack })
      return
    }
    // Flush first: the journal write is the one durable copy of the edits, and
    // it must be captured before the failed subtree's cleanup can run.
    flushRecoveryEditor()
    const facts = recoveryEditorSnapshot()
    this.setState({
      failure: {
        message: parts.message,
        stack,
        download: facts?.doc
          ? {
              filename: `${facts.docName.trim() || facts.docId || 'document'}.yaml`,
              text: stringifyYaml(facts.doc),
            }
          : null,
        hotUpdate,
      },
    })
    void recordCrashReport({ source: this.source(), message: parts.message, stack })
  }

  private source(): 'boundary' | 'viewport' {
    return this.props.scope === 'viewport' ? 'viewport' : 'boundary'
  }

  // The dev hot update that landed under this boundary, or null.
  private devHotUpdate(): HotUpdate | null {
    const update = lastHotUpdate()
    return update !== null && update !== this.updateAtMount ? update : null
  }

  // The report's stack: the throw, the component stack, and the dev tag naming
  // the update and the paths it swapped, so a reader can tell the crash from a
  // document bug.
  private stackWith(stack: string | null, info: ErrorInfo, hotUpdate: HotUpdate | null): string | null {
    const text = [
      stack,
      info.componentStack ? `Component stack:${info.componentStack}` : null,
      hotUpdate ? `After a dev code update ${hotUpdateSummary(hotUpdate)}` : null,
    ]
      .filter((part): part is string => part !== null && part !== '')
      .join('\n')
    return text || null
  }

  private handleReload = (): void => {
    // The viewport's reload is local: nothing outside the viewport subtree has
    // failed, so the page and its document state must survive. After a dev hot
    // update it is not local: the remount would re-enter the tree the swap tore,
    // so the page reload is the one exit there too.
    if (this.props.scope === 'viewport' && this.state.failure?.hotUpdate == null) {
      this.setState(previous => ({
        error: null,
        failure: null,
        generation: previous.generation + 1,
      }))
      return
    }
    window.location.reload()
  }

  render(): ReactNode {
    const { error, failure, generation } = this.state
    const { children, scope, subject } = this.props
    if (!error) return <Fragment key={generation}>{children}</Fragment>
    // The first fallback render happens before componentDidCatch fills the
    // failure, so the thrown error is the message until then; a later catch must
    // not replace it.
    const message = failure?.message ?? (error.message || String(error))
    if (scope === 'viewport') {
      return (
        <FailurePanel
          scope="viewport"
          detail={message}
          stack={failure?.stack ?? null}
          hotUpdate={failure?.hotUpdate ?? null}
          report={false}
          onReload={this.handleReload}
        />
      )
    }
    return (
      <FailureDialog
        scope="editor"
        subject={subject}
        detail={message}
        stack={failure?.stack ?? null}
        hotUpdate={failure?.hotUpdate ?? null}
        report={false}
        download={failure?.download ?? null}
        onReload={this.handleReload}
      />
    )
  }
}
