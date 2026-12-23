import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, waitFor, fireEvent, act } from '@testing-library/react'
import { installPointerEventStub } from '@/testing/pointerEventStub'
import { readWorkspaceOrderIds } from '@/workspace/order'
import { freshLocalDb, renderWorkspaces, seedStore } from './workspacesHarness'

// jsdom has no PointerEvent; without the stub fireEvent drops button, id and type.
installPointerEventStub('mouse')

// The browser's order selector and pointer gestures run against the real store:
// a fake store would let a page-side-only reorder pass while nothing persisted.
describe('Workspaces custom order', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    freshLocalDb()
    localStorage.clear()
    window.history.pushState({}, '', '/')
  })

  async function seed(names: string[]): Promise<string[]> {
    const store = seedStore()
    const ids: string[] = []
    for (const name of names) ids.push((await store.create(name)).workspace)
    return ids
  }

  // Three 100x80 columns with a 20px gutter. The rects come from the tiles'
  // original positions, so a live reflow cannot move the drop slot under us.
  function stubGrid(ids: string[]) {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      const id = (this as HTMLElement).dataset.workspace
      const index = ids.indexOf(id ?? '')
      const left = index < 0 ? 0 : (index % 3) * 120
      const top = index < 0 ? 0 : Math.floor(index / 3) * 100
      return {
        left, top, width: 100, height: 80, right: left + 100, bottom: top + 80,
        x: left, y: top, toJSON: () => ({}),
      } as DOMRect
    })
  }

  const tile = (name: string) => screen.getByText(name, { selector: '.doc-tile-name' }).closest('.doc-tile') as HTMLElement
  const visibleNames = () => Array.from(document.querySelectorAll('.doc-tile .doc-tile-name')).map(el => el.textContent)
  const press = (el: HTMLElement, x: number, y: number, pointerType = 'mouse') => fireEvent.pointerDown(el, {
    bubbles: true, cancelable: true, button: 0, isPrimary: true, pointerId: 1, pointerType, clientX: x, clientY: y,
  })
  const move = (x: number, y: number) => fireEvent.pointerMove(window, { pointerId: 1, buttons: 1, clientX: x, clientY: y })
  // The mouse moving with no button held: its release never reached the page.
  const buttonlessMove = (x: number, y: number) => fireEvent.pointerMove(window, { pointerId: 1, buttons: 0, clientX: x, clientY: y })
  const release = (x: number, y: number) => fireEvent.pointerUp(window, { pointerId: 1, clientX: x, clientY: y })
  const choose = (label: 'Date' | 'Custom') => fireEvent.click(screen.getByRole('button', { name: label }))
  // The browser owns a touchmove until the long press activates: if a blocker
  // were installed earlier, preventDefault would stop the grid from scrolling.
  const touchMoveBlocked = () => {
    const event = new Event('touchmove', { bubbles: true, cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('defaults to Date and remembers Custom across a remount', async () => {
    await seed(['Alpha'])
    const first = renderWorkspaces()
    await waitFor(() => expect(tile('Alpha')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Date' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Custom' })).toHaveAttribute('aria-pressed', 'false')

    choose('Custom')
    expect(screen.getByRole('button', { name: 'Custom' })).toHaveAttribute('aria-pressed', 'true')
    expect(JSON.parse(localStorage.getItem('oversolved.preferences')!)).toMatchObject({ workspace_sort: 'custom' })

    first.unmount()
    renderWorkspaces()
    await waitFor(() => expect(tile('Alpha')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Custom' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('drags the third tile before the first, reflowing live and committing once', async () => {
    const [a, b, c] = await seed(['A', 'B', 'C'])
    stubGrid([a, b, c])
    const store = seedStore()
    const moveSpy = vi.spyOn(store, 'moveWorkspace')
    renderWorkspaces()
    await waitFor(() => expect(tile('C')).toBeTruthy())
    choose('Custom')
    await waitFor(() => expect(visibleNames()).toEqual(['A', 'B', 'C']))

    expect(tile('C')).toHaveClass('draggable')
    press(tile('C'), 290, 40)
    move(300, 44)
    expect(document.querySelector('.doc-tile.dragging')).toBeTruthy()
    move(10, 40)
    expect(visibleNames()).toEqual(['C', 'A', 'B'])
    // C is drawn at slot 0, 240px right of where it was pressed, and the
    // pointer is 280px left of the press. The lift cancels that cell move
    // instead of adding to it, so the tile stays under the cursor.
    expect(tile('C').style.transform).toBe('translate(-40px, 0px)')
    release(10, 40)

    await waitFor(() => expect(moveSpy).toHaveBeenCalledTimes(1))
    expect(moveSpy).toHaveBeenCalledWith(c, 0)
    await waitFor(() => expect(visibleNames()).toEqual(['C', 'A', 'B']))
    expect(document.querySelector('.doc-tile.dragging')).toBeNull()
  })

  it('persists the same order it previews when a tile moves forward', async () => {
    const [a, b, c] = await seed(['A', 'B', 'C'])
    stubGrid([a, b, c])
    const store = seedStore()
    const moveSpy = vi.spyOn(store, 'moveWorkspace')
    renderWorkspaces()
    await waitFor(() => expect(tile('A')).toBeTruthy())
    choose('Custom')
    await waitFor(() => expect(visibleNames()).toEqual(['A', 'B', 'C']))

    press(tile('A'), 50, 40)
    move(300, 44)
    move(230, 40)
    // A is before C in the preview, so it must land before C in the store too.
    expect(visibleNames()).toEqual(['B', 'A', 'C'])
    release(230, 40)

    await waitFor(() => expect(moveSpy).toHaveBeenCalledTimes(1))
    expect(moveSpy).toHaveBeenCalledWith(a, 1)
    await waitFor(() => expect(visibleNames()).toEqual(['B', 'A', 'C']))
    expect(await readWorkspaceOrderIds()).toEqual([b, a, c])
  })

  it('drops after the last visible tile without crossing a trashed one', async () => {
    const [a, b, c] = await seed(['A', 'B', 'C'])
    const store = seedStore()
    await store.trash(c)
    stubGrid([a, b, c])
    const moveSpy = vi.spyOn(store, 'moveWorkspace')
    renderWorkspaces()
    await waitFor(() => expect(tile('A')).toBeTruthy())
    choose('Custom')
    await waitFor(() => expect(visibleNames()).toEqual(['A', 'B']))

    press(tile('A'), 50, 40)
    move(300, 44)
    move(230, 40)
    expect(visibleNames()).toEqual(['B', 'A'])
    release(230, 40)

    await waitFor(() => expect(moveSpy).toHaveBeenCalledTimes(1))
    expect(moveSpy).toHaveBeenCalledWith(a, 1)
    // C is trashed but keeps its slot behind the two live tiles.
    expect(await readWorkspaceOrderIds()).toEqual([b, a, c])
  })

  it('leaves tiles not draggable in Date, during search and in the trash', async () => {
    const [a, b] = await seed(['Alpha', 'Beta'])
    stubGrid([a, b])
    const store = seedStore()
    const moveSpy = vi.spyOn(store, 'moveWorkspace')
    renderWorkspaces()
    await waitFor(() => expect(tile('Alpha')).toBeTruthy())
    expect(tile('Alpha')).not.toHaveClass('draggable')

    choose('Custom')
    expect(tile('Alpha')).toHaveClass('draggable')
    fireEvent.change(screen.getByPlaceholderText('Search workspaces...'), { target: { value: 'alpha' } })
    // Wait out the debounce on the real clock. Faking timers here used to strand
    // the search's IndexedDB transaction: fake-indexeddb queues its tasks on
    // setImmediate, which vitest's default fake timers freeze, and restoring real
    // timers drops them, so the next write waited on that transaction forever.
    await waitFor(() => expect(screen.queryByText('Beta', { selector: '.doc-tile-name' })).toBeNull(), { timeout: 5000 })
    expect(screen.getByText(/Drag is off while searching/)).toBeTruthy()
    expect(tile('Alpha')).not.toHaveClass('draggable')

    fireEvent.click(screen.getByTitle('Clear search'))
    await waitFor(() => expect(tile('Alpha')).toHaveClass('draggable'))
    await store.trash(a)
    fireEvent.click(screen.getByText('Trash'))
    await waitFor(() => expect(tile('Alpha')).toBeTruthy())
    expect(tile('Alpha')).not.toHaveClass('draggable')

    press(tile('Alpha'), 50, 40)
    move(10, 40)
    release(10, 40)
    expect(moveSpy).not.toHaveBeenCalled()
  })

  it('refuses the native drag on tiles in Custom, and only there', async () => {
    const [a] = await seed(['Alpha'])
    stubGrid([a])
    renderWorkspaces()
    await waitFor(() => expect(tile('Alpha')).toBeTruthy())
    const preview = () => tile('Alpha').querySelector('.doc-tile-preview') as HTMLElement
    const link = () => tile('Alpha').querySelector('.doc-tile-link') as HTMLElement

    // Date keeps the browser's native link drag.
    expect(fireEvent.dragStart(preview())).toBe(true)
    expect(fireEvent.dragStart(link())).toBe(true)

    choose('Custom')
    expect(tile('Alpha')).toHaveClass('draggable')
    expect(fireEvent.dragStart(preview())).toBe(false)
    expect(fireEvent.dragStart(link())).toBe(false)
  })

  it('keeps the native drag on tiles in the trash and while searching', async () => {
    const [a] = await seed(['Alpha'])
    stubGrid([a])
    renderWorkspaces()
    await waitFor(() => expect(tile('Alpha')).toBeTruthy())
    const preview = () => tile('Alpha').querySelector('.doc-tile-preview') as HTMLElement
    choose('Custom')
    expect(tile('Alpha')).toHaveClass('draggable')

    // A search turns dragging off, so the native drag comes back with it.
    fireEvent.change(screen.getByPlaceholderText('Search workspaces...'), { target: { value: 'alpha' } })
    expect(tile('Alpha')).not.toHaveClass('draggable')
    expect(fireEvent.dragStart(preview())).toBe(true)
    // The debounce lands inside act, so its timer cannot fire into a later test.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 320)) })
    fireEvent.click(screen.getByTitle('Clear search'))
    await waitFor(() => expect(tile('Alpha')).toHaveClass('draggable'))

    // The trash keeps its tiles put even in Custom.
    await act(async () => { await seedStore().trash(a) })
    fireEvent.click(screen.getByText('Trash'))
    await waitFor(() => expect(tile('Alpha')).toBeTruthy())
    expect(tile('Alpha')).not.toHaveClass('draggable')
    expect(fireEvent.dragStart(preview())).toBe(true)
  })

  it('refuses the touch callout menu while a gesture is pending, so a hold cannot cancel it', async () => {
    const [a, b] = await seed(['Alpha', 'Beta'])
    stubGrid([a, b])
    renderWorkspaces()
    await waitFor(() => expect(tile('Alpha')).toBeTruthy())
    choose('Custom')
    const preview = () => tile('Alpha').querySelector('.doc-tile-preview') as HTMLElement

    // No gesture, so a right click still opens the browser's menu.
    expect(fireEvent.contextMenu(preview())).toBe(true)

    // A mouse press is not the touch hold, so its menu is untouched either.
    press(tile('Alpha'), 50, 40)
    expect(fireEvent.contextMenu(preview())).toBe(true)
    release(50, 40)

    // The long press that a finger needs to start a drag must not raise the
    // link's callout menu, which would cancel the pointer.
    press(tile('Alpha'), 50, 40, 'touch')
    expect(fireEvent.contextMenu(preview())).toBe(false)
    release(50, 40)
    expect(fireEvent.contextMenu(preview())).toBe(true)
  })

  it('still opens a workspace when the tile is clicked without movement', async () => {
    const [a, b] = await seed(['Alpha', 'Beta'])
    stubGrid([a, b])
    renderWorkspaces()
    await waitFor(() => expect(tile('Alpha')).toBeTruthy())
    choose('Custom')

    press(tile('Alpha'), 50, 40)
    release(50, 40)
    fireEvent.click(tile('Alpha').querySelector('.doc-tile-link')!)

    await waitFor(() => expect(window.location.pathname).toBe(`/workspaces/${a}`))
    expect(document.querySelector('.doc-tile.dragging')).toBeNull()
  })

  it('starts a touch drag on a long press, not on a quick swipe', async () => {
    const [a, b, c] = await seed(['A', 'B', 'C'])
    stubGrid([a, b, c])
    const moveSpy = vi.spyOn(seedStore(), 'moveWorkspace')
    renderWorkspaces()
    await waitFor(() => expect(tile('C')).toBeTruthy())
    choose('Custom')
    await waitFor(() => expect(visibleNames()).toEqual(['A', 'B', 'C']))

    press(tile('C'), 290, 40, 'touch')
    move(300, 44)
    expect(document.querySelector('.doc-tile.dragging')).toBeNull()
    expect(touchMoveBlocked()).toBe(false)
    release(300, 44)
    expect(moveSpy).not.toHaveBeenCalled()

    press(tile('C'), 290, 40, 'touch')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 380)) })
    expect(document.querySelector('.doc-tile.dragging')).toBeTruthy()
    expect(touchMoveBlocked()).toBe(true)
    move(10, 40)
    release(10, 40)

    await waitFor(() => expect(moveSpy).toHaveBeenCalledWith(c, 0))
  })

  it('Escape cancels a drag without calling moveWorkspace', async () => {
    const [a, b, c] = await seed(['A', 'B', 'C'])
    stubGrid([a, b, c])
    const moveSpy = vi.spyOn(seedStore(), 'moveWorkspace')
    renderWorkspaces()
    await waitFor(() => expect(tile('C')).toBeTruthy())
    choose('Custom')
    await waitFor(() => expect(visibleNames()).toEqual(['A', 'B', 'C']))

    press(tile('C'), 290, 40)
    move(10, 40)
    expect(visibleNames()).toEqual(['C', 'A', 'B'])
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(visibleNames()).toEqual(['A', 'B', 'C'])
    release(10, 40)
    expect(moveSpy).not.toHaveBeenCalled()
  })

  it('lifts nothing when the release of a plain press was lost', async () => {
    const [a, b, c] = await seed(['A', 'B', 'C'])
    stubGrid([a, b, c])
    const moveSpy = vi.spyOn(seedStore(), 'moveWorkspace')
    renderWorkspaces()
    await waitFor(() => expect(tile('C')).toBeTruthy())
    choose('Custom')
    await waitFor(() => expect(visibleNames()).toEqual(['A', 'B', 'C']))

    press(tile('C'), 290, 40)
    buttonlessMove(10, 40)
    // The gesture is over, so a later press-less button drag moves nothing.
    move(10, 40)
    expect(document.querySelector('.doc-tile.dragging')).toBeNull()
    expect(visibleNames()).toEqual(['A', 'B', 'C'])
    release(10, 40)
    expect(moveSpy).not.toHaveBeenCalled()
  })

  it('drops a lifted tile back when its release was lost', async () => {
    const [a, b, c] = await seed(['A', 'B', 'C'])
    stubGrid([a, b, c])
    const moveSpy = vi.spyOn(seedStore(), 'moveWorkspace')
    renderWorkspaces()
    await waitFor(() => expect(tile('C')).toBeTruthy())
    choose('Custom')
    await waitFor(() => expect(visibleNames()).toEqual(['A', 'B', 'C']))

    press(tile('C'), 290, 40)
    move(300, 44)
    move(10, 40)
    expect(visibleNames()).toEqual(['C', 'A', 'B'])
    buttonlessMove(10, 40)
    expect(document.querySelector('.doc-tile.dragging')).toBeNull()
    expect(visibleNames()).toEqual(['A', 'B', 'C'])
    release(10, 40)
    expect(moveSpy).not.toHaveBeenCalled()
  })

  it('sees a release that a handler below the window stops', async () => {
    const [a, b, c] = await seed(['A', 'B', 'C'])
    stubGrid([a, b, c])
    renderWorkspaces()
    await waitFor(() => expect(tile('C')).toBeTruthy())
    choose('Custom')
    await waitFor(() => expect(visibleNames()).toEqual(['A', 'B', 'C']))

    press(tile('C'), 290, 40)
    const stop = (e: Event) => e.stopPropagation()
    document.body.addEventListener('pointerup', stop)
    fireEvent.pointerUp(document.body, { pointerId: 1, clientX: 290, clientY: 40 })
    document.body.removeEventListener('pointerup', stop)
    move(10, 40)
    expect(document.querySelector('.doc-tile.dragging')).toBeNull()
  })
})
