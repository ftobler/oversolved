// The dots button and the row's own right-click on a Parts card row both open
// the parts surface of the context menu. The page defaults an omitted surface
// to the viewport board, so these assertions keep a row's menu from silently
// switching boards.
import { describe, it, expect, beforeEach } from 'vitest'
import { fireEvent } from '@testing-library/react'
import { usePartEditorStore } from '@/stores/partEditorStore'
import { makeCallbacks, renderSidebar, resetStores } from './sidebarTestHarness'

beforeEach(() => {
  resetStores()
})

describe('PartsList context menu surface', () => {
  it('passes the parts surface and the body target from the dots button', () => {
    usePartEditorStore.setState({
      parts: { body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [] } },
      partLabels: { body_ex1: 'Ex One' },
      visibleParts: new Set(['body_ex1']),
    })
    const callbacks = makeCallbacks()
    const { container } = renderSidebar(callbacks)

    fireEvent.click(container.querySelector('.part-context-btn')!)

    expect(callbacks.onRightClick).toHaveBeenCalledWith(expect.any(Array), 'body:body_ex1', 'parts')
  })

  it('opens the same parts board from the row right-click', () => {
    usePartEditorStore.setState({
      parts: { body_ex1: { id: 'body_ex1', created_by: 'ex1', modified_by: [] } },
      partLabels: { body_ex1: 'Ex One' },
      visibleParts: new Set(['body_ex1']),
    })
    const callbacks = makeCallbacks()
    const { container } = renderSidebar(callbacks)

    const event = fireEvent.contextMenu(container.querySelector('.part-item')!, { clientX: 30, clientY: 90 })

    expect(event).toBe(false)  // preventDefault: no native menu over the row
    expect(callbacks.onRightClick).toHaveBeenCalledWith([30, 90], 'body:body_ex1', 'parts')
  })
})
