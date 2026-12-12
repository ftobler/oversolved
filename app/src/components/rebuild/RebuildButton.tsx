import { useState, useRef, useCallback, useEffect } from 'react'
import rebuildIcon from '@/assets/icons/context-rebuild.svg'
import { Icon } from '@/components/shared/Icon'
import { RebuildTimingPopover } from '@/components/rebuild/RebuildTimingPopover'
import { formatMs } from '@/components/rebuild/formatMs'
import type { TimingRow } from '@/components/rebuild/timingRows'
import { Spinner } from '@/components/shared/Spinner'
import type { RebuildValidation } from '@/types/cad'

interface RebuildButtonProps {
  // The last solve's phases, one row each. The label and the popover both read
  // the same list, so the part editor and the assembly share one button.
  timings: readonly TimingRow[]
  onClick: () => void
  isLoading?: boolean
  disabled?: boolean
  validation?: RebuildValidation | null
  // What the hover tooltip says. The accessible name stays "Rebuild geometry"
  // for both editors; the assembly only widens the tooltip to say what its
  // rebuild covers.
  title?: string
}

export function RebuildButton({ timings, onClick, isLoading, disabled, validation, title = 'Rebuild geometry (clears cache)' }: RebuildButtonProps) {
  const [isButtonHovered, setIsButtonHovered] = useState(false)
  const [isPopoverHovered, setIsPopoverHovered] = useState(false)
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // The popover lives on the document body, so it is placed against the button
  // itself rather than its DOM parent.
  const buttonRef = useRef<HTMLButtonElement>(null)

  const isVisible = isButtonHovered || isPopoverHovered
  const totalMs = timings.reduce((sum, row) => sum + row.ms, 0)

  const cancelHide = useCallback(() => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }, [])

  const scheduleHide = useCallback(() => {
    cancelHide()
    hideTimerRef.current = setTimeout(() => {
      setIsButtonHovered(false)
      setIsPopoverHovered(false)
    }, 500)
  }, [cancelHide])

  // A hover-then-navigate-away can unmount within the pending hide window;
  // without this the timeout still fires and calls setState on an unmounted
  // component.
  useEffect(() => cancelHide, [cancelHide])

  return (
    <div className="rebuild-button-container">
      {totalMs > 0 && (
        <span className="rebuild-time-label">{formatMs(totalMs)}</span>
      )}
      <button
        ref={buttonRef}
        className="rebuild-button"
        onClick={onClick}
        disabled={disabled || isLoading}
        title={title}
        aria-label="Rebuild geometry"
        onMouseEnter={() => {
          cancelHide()
          setIsButtonHovered(true)
        }}
        onMouseLeave={scheduleHide}
      >
        {isLoading ? (
          <Spinner className="rebuild-spinner" />
        ) : (
          <Icon src={rebuildIcon} />
        )}
      </button>

      <RebuildTimingPopover
        timings={timings}
        isVisible={isVisible}
        validation={validation}
        anchorRef={buttonRef}
        onMouseEnter={() => {
          cancelHide()
          setIsPopoverHovered(true)
        }}
        onMouseLeave={scheduleHide}
      />
    </div>
  )
}
