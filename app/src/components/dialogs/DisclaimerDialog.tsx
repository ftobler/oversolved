import { useState } from 'react'
import MessageDialog from './MessageDialog'
import { MonoBrandMark } from '@/components/brand/BrandMark'
import { useAboutDialogStore } from '@/stores/aboutDialogStore'
import { useStoragePersistenceStore } from '@/stores/storagePersistenceStore'
import { hasAcknowledgedDisclaimer, acknowledgeDisclaimer } from './disclaimerConsent'
import './DisclaimerDialog.css'

// Shown as the full URL rather than a "GitHub" label so it can be read off the
// dialog and typed elsewhere, not only clicked.
const GITHUB_URL = 'https://github.com/ftobler/oversolved'

// Plain-language notice, not a formal license text.
function disclaimerMessage() {
  return (
    <>
      <MonoBrandMark className="disclaimer-logo" hover />
      <p>Welcome to Oversolved, a 100% client side based browser CAD.</p>
      <p>
        This is an early development version. Things are expected to break
        without warning and without fallback.
      </p>
      <p>
        Sourcecode: <a href={GITHUB_URL} target="_blank" rel="noreferrer">{GITHUB_URL}</a>
      </p>
      <p>This app uses cookies.</p>
    </>
  )
}

// Shown on every page. Only OK (or Enter) sets the 48h snooze cookie; the
// close button, overlay and Escape just hide it for this mount, so it comes
// back on the next page load until it is properly acknowledged.
//
// Doubles as the app's about box: the same notice is what the documents-overview
// burger reopens, through the store (aboutDialogStore). The greeting and the
// on-demand open are tracked apart so dismissing one cannot leave the other
// latched open.
export default function DisclaimerDialog() {
  const [greeting, setGreeting] = useState(() => !hasAcknowledgedDisclaimer())
  const requested = useAboutDialogStore(s => s.open)
  const isOpen = greeting || requested

  const close = () => {
    setGreeting(false)
    useAboutDialogStore.getState().closeAbout()
  }

  const acknowledge = () => {
    acknowledgeDisclaimer()
    // The gesture the persistence request rides on: asking can prompt, so it
    // waits for this click rather than firing at boot. Some engines answer
    // from their own heuristics and never show one.
    useStoragePersistenceStore.getState().request()
    close()
  }

  return (
    <MessageDialog
      isOpen={isOpen}
      title="Welcome to Oversolved"
      message={disclaimerMessage()}
      variant="info"
      onConfirm={acknowledge}
      confirmLabel="OK"
      showCancel={false}
      onClose={close}
    />
  )
}
