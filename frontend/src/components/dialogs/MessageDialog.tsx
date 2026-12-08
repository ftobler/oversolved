import { useEffect } from 'react'
import type { ReactNode } from 'react'
import Dialog from '@/components/dialogs/Dialog'
import './MessageDialog.css'

export type MessageVariant = 'info' | 'success' | 'error'

interface MessageDialogProps {
  isOpen: boolean
  title: string
  message: ReactNode  // plain strings render with pre-wrap; JSX for rich content
  variant?: MessageVariant
  onClose: () => void
  onConfirm?: () => void
  confirmLabel?: string
  cancelLabel?: string
  showCancel?: boolean  // confirm-only mode: keep onConfirm semantics but drop the cancel button
  busy?: boolean  // passthrough to the shell, which seals every exit; see below for Enter
  extraAction?: { label: string; onClick: () => void; disabled?: boolean }  // third choice, see Dialog
}

const ICON: Record<MessageVariant, string> = {
  info: 'info',
  success: 'check_circle',
  error: 'error',
}

// A message box built on the shared dialog shell. What it adds over the shell is
// the variant's icon shape, Enter-to-acknowledge, and an OK-only mode for
// dialogs that carry no decision. The icon wears the title colour like every
// dialog icon: the shape, not a tint, says info, success or error.
export default function MessageDialog({ isOpen, title, message, variant = 'info', onClose, onConfirm, confirmLabel = 'Confirm', cancelLabel = 'Cancel', showCancel = true, busy = false, extraAction }: MessageDialogProps) {
  // Escape comes from the shell. Enter stays here: it is only safe because a
  // message box holds no field a newline could belong to. It must honour `busy`
  // itself, since the shell only ever sees the buttons it disables: a held
  // Enter would otherwise keep firing the confirm the disabled button refuses.
  useEffect(() => {
    if (!isOpen || busy) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return
      e.preventDefault()
      if (onConfirm) {
        onConfirm()
      } else {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isOpen, busy, onClose, onConfirm])

  // Without a confirm handler the dialog is an acknowledgement: a lone OK that
  // closes, and no cancel to sit beside it.
  const isAcknowledgement = !onConfirm

  return (
    <Dialog
      isOpen={isOpen}
      title={title}
      icon={ICON[variant]}
      className="message-dialog"
      onClose={onClose}
      onConfirm={isAcknowledgement ? onClose : onConfirm}
      confirmLabel={isAcknowledgement ? 'OK' : confirmLabel}
      cancelLabel={cancelLabel}
      showCancel={!isAcknowledgement && showCancel}
      busy={busy}
      extraAction={extraAction}
      autoFocusConfirm
    >
      {/* div, not p: rich messages may contain their own paragraphs */}
      <div className="message-dialog-message">{message}</div>
    </Dialog>
  )
}
