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
// The flush reads the session through the recovery registry, never React
// state: at this point the failed tree's state is exactly what cannot be
// trusted, while the DocSession and its journal sink are plain objects that
// outlive the render.
import { Component, Fragment, type ErrorInfo, type ReactNode } from 'react'
import { stringify as stringifyYaml } from 'yaml'
import { errorParts, recordCrashReport } from '@/recovery/crashReports'
import { flushRecoveryEditor, recoveryEditorSnapshot } from '@/recovery/autosave'
import FailurePanel, { FailureDialog, type CapturedDownload } from '@/components/shared/FailurePanel'

interface EditorErrorBoundaryProps {
  children: ReactNode
  scope: 'editor' | 'viewport'
  // What the editor-scope dialog names as having come down ("part editor").
  subject?: string
}

interface EditorErrorBoundaryState {
  error: Error | null
  download: CapturedDownload | null
  stack: string | null
  // Bumped by a viewport reload so the recovered subtree is a fresh mount
  // rather than a reuse of the tree React kept from before the throw.
  generation: number
}

export default class EditorErrorBoundary extends Component<EditorErrorBoundaryProps, EditorErrorBoundaryState> {
  state: EditorErrorBoundaryState = { error: null, download: null, stack: null, generation: 0 }

  static getDerivedStateFromError(error: Error): Partial<EditorErrorBoundaryState> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Flush first: the journal write is the one durable copy of the edits, and
    // it must be captured before the failed subtree's cleanup can run.
    flushRecoveryEditor()
    const facts = recoveryEditorSnapshot()
    const parts = errorParts(error)
    const stack = [parts.stack, info.componentStack ? `Component stack:${info.componentStack}` : null]
      .filter((part): part is string => part !== null && part !== '')
      .join('\n')
    this.setState({
      stack: stack || null,
      download: facts?.doc
        ? {
            filename: `${facts.docName.trim() || facts.docId || 'document'}.yaml`,
            text: stringifyYaml(facts.doc),
          }
        : null,
    })
    void recordCrashReport({
      source: this.props.scope === 'viewport' ? 'viewport' : 'boundary',
      message: parts.message,
      stack: stack || null,
    })
  }

  private handleReload = (): void => {
    // The viewport's reload is local: nothing outside the viewport subtree has
    // failed, so the page and its document state must survive.
    if (this.props.scope === 'viewport') {
      this.setState(previous => ({
        error: null,
        download: null,
        stack: null,
        generation: previous.generation + 1,
      }))
      return
    }
    window.location.reload()
  }

  render(): ReactNode {
    const { error, download, stack, generation } = this.state
    const { children, scope, subject } = this.props
    if (!error) return <Fragment key={generation}>{children}</Fragment>
    const message = error.message || String(error)
    if (scope === 'viewport') {
      return (
        <FailurePanel
          scope="viewport"
          detail={message}
          stack={stack}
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
        stack={stack}
        report={false}
        download={download}
        onReload={this.handleReload}
      />
    )
  }
}
