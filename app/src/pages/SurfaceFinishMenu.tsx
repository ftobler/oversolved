import { useRef, useState } from 'react'
import './SurfaceFinishMenu.css'
import type { Axis3, PartFinish } from '@/types/cad'
import { finishLabel } from '@/components/Geometry3D/surfaceFinish'

interface SurfaceFinishMenuProps {
  finish: PartFinish | null
  onChange: (finish: PartFinish | null) => void
}

const FDM_DIRECTIONS: readonly Axis3[] = ['z', 'y', 'x']

// The Surface row's dropdown: Smooth, Textured and an FDM submenu of build
// directions. Escape and ArrowLeft close the open menu layer only, never the
// popover behind it; the popover's own Escape cancels the edit.
export default function SurfaceFinishMenu({ finish, onChange }: SurfaceFinishMenuProps) {
  const [open, setOpen] = useState(false)
  const [submenuOpen, setSubmenuOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const fdmButtonRef = useRef<HTMLButtonElement>(null)

  const choose = (next: PartFinish | null) => {
    onChange(next)
    setSubmenuOpen(false)
    setOpen(false)
    // The menu items unmount on select; put focus back on the trigger so the
    // popover's focus trap stays inside the popover.
    triggerRef.current?.focus()
  }

  return (
    <div
      className="surface-finish-menu"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && open) {
          e.preventDefault()
          e.stopPropagation()
          if (submenuOpen) {
            setSubmenuOpen(false)
            fdmButtonRef.current?.focus()
          } else {
            setOpen(false)
            triggerRef.current?.focus()
          }
          return
        }
        if (e.key === 'ArrowLeft' && open && submenuOpen) {
          e.preventDefault()
          e.stopPropagation()
          setSubmenuOpen(false)
          fdmButtonRef.current?.focus()
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="surface-finish-button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen(prev => !prev)
          setSubmenuOpen(false)
        }}
      >
        <span>{finishLabel(finish)}</span>
        <span className="material-icons surface-finish-caret" aria-hidden="true">expand_more</span>
      </button>
      {open && (
        <div className="surface-finish-list" role="menu" aria-label="Surface finish">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={finish === null}
            className={`surface-finish-item ${finish === null ? 'selected' : ''}`}
            onClick={() => choose(null)}
          >
            Smooth
          </button>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={finish?.kind === 'textured'}
            className={`surface-finish-item ${finish?.kind === 'textured' ? 'selected' : ''}`}
            onClick={() => choose({ kind: 'textured' })}
          >
            Textured
          </button>
          <div
            role="none"
            className="surface-finish-fdm"
            onMouseEnter={() => setSubmenuOpen(true)}
          >
            <button
              ref={fdmButtonRef}
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={submenuOpen}
              className={`surface-finish-item surface-finish-fdm-item ${finish?.kind === 'fdm' ? 'selected' : ''}`}
              onClick={() => setSubmenuOpen(true)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight') {
                  e.preventDefault()
                  e.stopPropagation()
                  setSubmenuOpen(true)
                }
              }}
            >
              <span>FDM</span>
              <span className="surface-finish-arrow" aria-hidden="true">▸</span>
            </button>
            {submenuOpen && (
              <div className="surface-finish-submenu" role="menu" aria-label="FDM build direction">
                {FDM_DIRECTIONS.map((up) => {
                  const checked = finish?.kind === 'fdm' && finish.up === up
                  return (
                    <button
                      key={up}
                      type="button"
                      role="menuitemradio"
                      aria-checked={checked}
                      className={`surface-finish-item ${checked ? 'selected' : ''}`}
                      onClick={() => choose({ kind: 'fdm', up })}
                    >
                      {up.toUpperCase()} up
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
