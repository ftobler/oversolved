// The action buttons sit inside the feature row, and that row's own onClick
// selects the feature (FeatureTree.tsx). Any action button that lets the click
// bubble therefore performs its action AND changes the selection, which is
// never what the user asked for. While a feature is edited the row swaps its
// edit button for the OK/Cancel pair, so ending the edit does not require a
// trip to the floating FeatureEditPanel on the other side of the viewport.
import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { FeatureItemActions } from '@/components/layout/FeatureItemActions'
import { hasRowContextDoor } from '@/components/layout/featureRowDoor'

type Handlers = ReturnType<typeof makeHandlers>

function makeHandlers() {
  return {
    onEnterEditSketch: vi.fn(),
    onEnterEditFeature: vi.fn(),
    onEditCommit: vi.fn(),
    onEditCancel: vi.fn(),
    onToggleVisibility: vi.fn(),
    onToggleSuppression: vi.fn(),
    onRightClick: vi.fn(),
  }
}

/** Renders the actions inside a row whose click selects the feature, so a
 *  bubbling button click is observable as a rowClick call. */
function renderRow(
  over: {
    featureKind: string
    featureId?: string
    isEditing?: boolean
    isSuppressed?: boolean
    isBuiltIn?: boolean
    hasVisibility?: boolean
  },
  handlers: Handlers,
) {
  const rowClick = vi.fn()
  render(
    <div onClick={rowClick}>
      <FeatureItemActions
        featureKind={over.featureKind}
        featureId={over.featureId ?? 'f1'}
        isEditing={over.isEditing ?? false}
        isBuiltIn={over.isBuiltIn ?? false}
        isVisible={true}
        hasVisibility={over.hasVisibility ?? true}
        isSuppressed={over.isSuppressed}
        {...handlers}
      />
    </div>
  )
  return rowClick
}

describe('FeatureItemActions click isolation', () => {
  it('does not select the feature when the sketch edit button is clicked', () => {
    const handlers = makeHandlers()
    const rowClick = renderRow({ featureKind: 'sketch' }, handlers)
    fireEvent.click(document.querySelector('.feature-edit-btn')!)
    expect(handlers.onEnterEditSketch).toHaveBeenCalledWith('f1')
    expect(rowClick).not.toHaveBeenCalled()
  })

  it('does not select the feature when a non-sketch edit button is clicked', () => {
    const handlers = makeHandlers()
    const rowClick = renderRow({ featureKind: 'extrude' }, handlers)
    fireEvent.click(document.querySelector('.feature-edit-btn')!)
    expect(handlers.onEnterEditFeature).toHaveBeenCalledWith('f1')
    expect(rowClick).not.toHaveBeenCalled()
  })

  it('keeps every other action button from reaching the row', () => {
    const handlers = makeHandlers()
    const rowClick = renderRow({ featureKind: 'sketch' }, handlers)
    fireEvent.click(document.querySelector('.feature-visibility-btn')!)
    fireEvent.click(document.querySelector('.feature-context-btn')!)
    expect(handlers.onToggleVisibility).toHaveBeenCalledWith('f1')
    expect(handlers.onRightClick).toHaveBeenCalledTimes(1)
    // The row names the tree surface explicitly; without it the page would
    // fall back to the viewport board and show Color and Export on a feature.
    expect(handlers.onRightClick).toHaveBeenCalledWith(expect.any(Array), 'f1', 'tree')
    expect(rowClick).not.toHaveBeenCalled()
  })

  it('trades the pencil and the eye for unsuppress on a suppressed row', () => {
    // The solve skips a suppressed feature, so editing or hiding it would act
    // on nothing visible (user, 2026-12-05). The tridot stays beside it.
    const handlers = makeHandlers()
    const rowClick = renderRow({ featureKind: 'sketch', isSuppressed: true }, handlers)
    expect(document.querySelector('.feature-edit-btn')).toBeNull()
    expect(document.querySelector('.feature-visibility-btn')).toBeNull()
    expect(document.querySelector('.feature-visibility-placeholder')).toBeNull()
    const buttons = [...document.querySelectorAll('.feature-item-actions > *')].map(el => el.className)
    expect(buttons).toEqual(['feature-unsuppress-btn', 'feature-context-btn'])

    fireEvent.click(document.querySelector('.feature-unsuppress-btn')!)
    // The context menu's own command with its Unsuppress arguments.
    expect(handlers.onToggleSuppression).toHaveBeenCalledWith('f1', false)
    expect(rowClick).not.toHaveBeenCalled()
  })

  it('offers no unsuppress on a row that is not suppressed', () => {
    renderRow({ featureKind: 'extrude' }, makeHandlers())
    expect(document.querySelector('.feature-unsuppress-btn')).toBeNull()
  })

  it('gives a built-in plane row a door to the board that serves New Sketch', () => {
    const handlers = makeHandlers()
    const rowClick = renderRow({ featureKind: 'plane', featureId: 'Front', isBuiltIn: true }, handlers)
    fireEvent.click(document.querySelector('.feature-context-btn')!)
    // The door names the built-in id and the tree surface, the pair the board
    // keys the sketch plane off.
    expect(handlers.onRightClick).toHaveBeenCalledWith(expect.any(Array), 'Front', 'tree')
    expect(rowClick).not.toHaveBeenCalled()
  })

  it('keeps the Origin row doorless: no slot on the board acts on a datum point', () => {
    const handlers = makeHandlers()
    // hasVisibility false matches the tree: the origin kind has no eye.
    renderRow({ featureKind: 'origin', featureId: 'Origin', isBuiltIn: true, hasVisibility: false }, handlers)
    expect(document.querySelector('.feature-context-btn')).toBeNull()
  })

  it('pins the door rule both gestures share', () => {
    // The row's right-click (FeatureTree) asks the same question the tridot
    // answers. A built-in mistyped as a plane stays doorless through the id,
    // so no gesture can bind a sketch to `@builtin_origin`.
    expect(hasRowContextDoor('plane', 'Front', true)).toBe(true)
    expect(hasRowContextDoor('plane', 'p1', false)).toBe(true)
    expect(hasRowContextDoor('extrude', 'ex1', false)).toBe(true)
    expect(hasRowContextDoor('origin', 'Origin', true)).toBe(false)
    expect(hasRowContextDoor('plane', 'Origin', true)).toBe(false)
    expect(hasRowContextDoor(undefined, 'Origin', true)).toBe(false)
    expect(hasRowContextDoor(undefined, 'weird', false)).toBe(true)
  })

  it('shows the OK/Cancel pair in the row while the feature is edited', () => {
    const handlers = makeHandlers()
    const rowClick = renderRow({ featureKind: 'sketch', isEditing: true }, handlers)
    fireEvent.click(document.querySelector('.feature-ok-btn')!)
    fireEvent.click(document.querySelector('.feature-cancel-btn')!)
    expect(handlers.onEditCommit).toHaveBeenCalledTimes(1)
    expect(handlers.onEditCancel).toHaveBeenCalledTimes(1)
    expect(rowClick).not.toHaveBeenCalled()
    // The context menu stays; the edit and visibility buttons make way.
    expect(document.querySelector('.feature-context-btn')).not.toBeNull()
    expect(document.querySelector('.feature-edit-btn')).toBeNull()
    expect(document.querySelector('.feature-visibility-btn')).toBeNull()
  })
})
