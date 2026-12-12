import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import DisclaimerDialog from '@/components/dialogs/DisclaimerDialog'
import { hasAcknowledgedDisclaimer, acknowledgeDisclaimer } from '@/components/dialogs/disclaimerConsent'
import { useAboutDialogStore } from '@/stores/aboutDialogStore'
import { resetStoragePersistenceRequest } from '@/stores/storagePersistenceStore'

const DIALOG_CSS = readFileSync(join(__dirname, '../DisclaimerDialog.css'), 'utf8')

// The rules inside the phone media block, sliced by balanced braces so moving a
// rule out of the block cannot still match here.
function phoneRules(): string {
  const start = DIALOG_CSS.indexOf('@media (max-width: 480px), (max-height: 640px)')
  if (start < 0) throw new Error('no phone media block in DisclaimerDialog.css')
  const open = DIALOG_CSS.indexOf('{', start)
  let depth = 0
  for (let i = open; i < DIALOG_CSS.length; i++) {
    if (DIALOG_CSS[i] === '{') depth += 1
    else if (DIALOG_CSS[i] === '}') {
      depth -= 1
      if (depth === 0) return DIALOG_CSS.slice(open + 1, i)
    }
  }
  throw new Error('unbalanced phone media block in DisclaimerDialog.css')
}

function clearDisclaimerCookie() {
  document.cookie = 'oversolved_disclaimer_ack=; max-age=0; path=/'
}

describe('DisclaimerDialog', () => {
  beforeEach(() => {
    clearDisclaimerCookie()
    useAboutDialogStore.getState().closeAbout()
    resetStoragePersistenceRequest()
    Object.defineProperty(navigator, 'storage', {
      value: undefined, configurable: true, writable: true,
    })
  })

  it('shows the welcome disclaimer when not yet acknowledged', () => {
    render(<DisclaimerDialog />)
    expect(screen.getByText('Welcome to Oversolved')).toBeInTheDocument()
    expect(screen.getByText(/100% client side based browser CAD/)).toBeInTheDocument()
    expect(screen.getAllByText(/early development version/).length).toBeGreaterThan(0)
    expect(screen.getByText(/uses cookies/)).toBeInTheDocument()
  })

  // The app has no server, so where the work lives and how to get it out is
  // load-bearing information, not fine print. Since the backend removal there
  // is no second copy anywhere.
  it('says where documents live and how to get them out', () => {
    render(<DisclaimerDialog />)
    expect(screen.getByText(/saved in this browser only, never uploaded/)).toBeInTheDocument()
    expect(screen.getByText(/Clearing this site's data deletes them/)).toBeInTheDocument()
    expect(screen.getByText(/Use Export to keep a copy of your own on disk/)).toBeInTheDocument()
  })

  it('reports the browser durability answer once it arrives', async () => {
    Object.defineProperty(navigator, 'storage', {
      value: { persisted: async () => false, persist: async () => false },
      configurable: true, writable: true,
    })
    render(<DisclaimerDialog />)
    expect(await screen.findByText(/may discard them when disk space runs short/)).toBeInTheDocument()
  })

  // Merely showing the notice must not prompt: asking for persistent storage
  // puts a permission doorhanger on screen in some engines, and this dialog is
  // the first thing a visitor sees.
  it('does not ask for persistent storage just by opening', async () => {
    const persist = vi.fn(async () => true)
    Object.defineProperty(navigator, 'storage', {
      value: { persisted: async () => false, persist },
      configurable: true, writable: true,
    })
    render(<DisclaimerDialog />)
    await screen.findByText(/may discard them when disk space runs short/)
    expect(persist).not.toHaveBeenCalled()
  })

  // OK is the gesture it rides on: the user has just read where the documents
  // live and that clearing site data deletes them.
  it('asks for persistent storage when the notice is acknowledged', async () => {
    const persist = vi.fn(async () => true)
    Object.defineProperty(navigator, 'storage', {
      value: { persisted: async () => false, persist },
      configurable: true, writable: true,
    })
    render(<DisclaimerDialog />)
    fireEvent.click(screen.getByText('OK'))
    await waitFor(() => expect(persist).toHaveBeenCalledTimes(1))
  })

  // Before the answer lands there is nothing honest to say about durability,
  // so the paragraph must carry no claim either way.
  it('makes no durability claim while the request is still in flight', () => {
    render(<DisclaimerDialog />)
    expect(screen.queryByText(/persistent storage/)).not.toBeInTheDocument()
  })

  it('states the usage and redistribution terms', () => {
    render(<DisclaimerDialog />)
    expect(screen.getByText(/break\s+without warning/)).toBeInTheDocument()
    expect(screen.getByText(/use is permitted for private\s+and commercial purposes/)).toBeInTheDocument()
    expect(screen.getByText(/Redistribution of the source code is not\s+allowed/)).toBeInTheDocument()
  })

  // The about box is where a visitor looks for the project home; the link must
  // open in a new tab so following it does not navigate away from the open doc.
  it('links to the GitHub repository', () => {
    render(<DisclaimerDialog />)
    const link = screen.getByRole('link', { name: 'https://github.com/ftobler/oversolved' })
    expect(link).toHaveAttribute('href', 'https://github.com/ftobler/oversolved')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noreferrer')
  })

  it('does not show when already acknowledged', () => {
    acknowledgeDisclaimer()
    render(<DisclaimerDialog />)
    expect(screen.queryByText('Welcome to Oversolved')).not.toBeInTheDocument()
  })

  it('OK dismisses the dialog and sets the acknowledgement cookie', () => {
    render(<DisclaimerDialog />)
    fireEvent.click(screen.getByText('OK'))
    expect(screen.queryByText('Welcome to Oversolved')).not.toBeInTheDocument()
    expect(hasAcknowledgedDisclaimer()).toBe(true)
  })

  it('the close button hides the dialog but does not set the cookie', () => {
    render(<DisclaimerDialog />)
    fireEvent.click(screen.getByTitle('Close'))
    expect(screen.queryByText('Welcome to Oversolved')).not.toBeInTheDocument()
    expect(hasAcknowledgedDisclaimer()).toBe(false)
  })

  it('shows no cancel button, only OK', () => {
    render(<DisclaimerDialog />)
    expect(screen.queryByText('Cancel')).not.toBeInTheDocument()
  })

  // One ink, because this surface is dark whatever the OS colour scheme says.
  it('shows the mono mark on the first-visit greeting', () => {
    render(<DisclaimerDialog />)
    expect(screen.getByTestId('brand-mono-mark')).toBeInTheDocument()
  })

  it('shows the mono mark when reopened as the about box', () => {
    acknowledgeDisclaimer()
    render(<DisclaimerDialog />)
    expect(screen.queryByTestId('brand-mono-mark')).not.toBeInTheDocument()

    act(() => { useAboutDialogStore.getState().openAbout() })
    expect(screen.getByTestId('brand-mono-mark')).toBeInTheDocument()
  })

  // BrandMark.css sizes .brand-mark by height (1em), which would collapse this
  // mark. The dialog's two-class selector has to outrank it rather than depend
  // on which sheet the bundler loads last. The mark is small on purpose: it is a
  // signature, and the copy is what a first-time visitor has to read.
  it('sizes its mark past the shared brand-mark rule', () => {
    expect(DIALOG_CSS).toMatch(/\.brand-mark\.disclaimer-logo\s*\{[^}]*display:\s*block;/)
    expect(DIALOG_CSS).toMatch(/\.brand-mark\.disclaimer-logo\s*\{[^}]*width:\s*96px;[^}]*height:\s*auto;/)
    expect(DIALOG_CSS).toMatch(/\.brand-mark\.disclaimer-logo\s*\{[^}]*margin:\s*0 auto var\(--space-3\);/)
    // On a phone the mark shrinks too, so logo to OK still fits without a
    // scroll.
    expect(phoneRules()).toMatch(/\.brand-mark\.disclaimer-logo\s*\{[^}]*width:\s*72px;/)
  })

  // The same notice doubles as the app's about box (the documents-overview
  // burger opens it), so an acknowledged disclaimer must still be re-openable.
  it('reopens on request even after it was acknowledged', () => {
    acknowledgeDisclaimer()
    render(<DisclaimerDialog />)
    expect(screen.queryByText('Welcome to Oversolved')).not.toBeInTheDocument()

    act(() => { useAboutDialogStore.getState().openAbout() })
    expect(screen.getByText('Welcome to Oversolved')).toBeInTheDocument()

    fireEvent.click(screen.getByTitle('Close'))
    expect(screen.queryByText('Welcome to Oversolved')).not.toBeInTheDocument()
    // Closing must clear the request, or the dialog would latch open forever.
    expect(useAboutDialogStore.getState().open).toBe(false)
  })
})
