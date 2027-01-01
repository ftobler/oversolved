import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  registerCommand,
  executeCommand,
  clearAllHandlers,
  dispatchKey,
} from '@/hooks/commandRegistry'
import { resolveKeybinding, shortcutFor } from '@/utils/core/keybindings'
import { useSketchEditorStore } from '@/stores/sketchEditorStore'
import { useEditorModeStore } from '@/stores/editorModeStore'

beforeEach(() => { clearAllHandlers() })
afterEach(() => {
  useSketchEditorStore.getState().setActiveFeatureId(null)
  useEditorModeStore.getState().setActiveEditor(null)
})

function fakeKey(key: string, extra: Record<string, boolean> = {}): KeyboardEvent {
  return { key, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, preventDefault: vi.fn(), ...extra } as unknown as KeyboardEvent
}

describe('keyboard command dispatch', () => {
  it('p resolves to toggle_plane_visibility in both part modes', () => {
    expect(resolveKeybinding('p', 'part', true)).toEqual({ command: 'toggle_plane_visibility', scope: 'part' })
    expect(resolveKeybinding('p', 'part', false)).toEqual({ command: 'toggle_plane_visibility', scope: 'part' })
  })

  it('no key resolves to apply_parallel in part', () => {
    for (const inSketch of [false, true]) {
      expect(shortcutFor('part', 'apply_parallel')).toBeUndefined()
      expect(resolveKeybinding('p', 'part', inSketch)?.command).not.toBe('apply_parallel')
    }
  })

  it('y resolves to toggle_sketch_plane_visibility in both part modes', () => {
    expect(resolveKeybinding('y', 'part', true)?.command).toBe('toggle_sketch_plane_visibility')
    expect(resolveKeybinding('y', 'part', false)?.command).toBe('toggle_sketch_plane_visibility')
  })

  it('executeCommand resolves undo to the undo handler and not redo', () => {
    const undo = vi.fn()
    const redo = vi.fn()
    registerCommand('undo', undo)
    registerCommand('redo', redo)
    executeCommand('undo')
    expect(undo).toHaveBeenCalledOnce()
    expect(redo).not.toHaveBeenCalled()
  })

  it('executeCommand resolves redo to the redo handler and not undo', () => {
    const undo = vi.fn()
    const redo = vi.fn()
    registerCommand('undo', undo)
    registerCommand('redo', redo)
    executeCommand('redo')
    expect(redo).toHaveBeenCalledOnce()
    expect(undo).not.toHaveBeenCalled()
  })

  it('ctrl+z resolves to undo and marks the event handled', () => {
    const undo = vi.fn()
    const redo = vi.fn()
    registerCommand('undo', undo)
    registerCommand('redo', redo)
    const event = fakeKey('z', { ctrlKey: true })
    expect(dispatchKey(event)).toBe(true)
    expect(undo).toHaveBeenCalledOnce()
    expect(redo).not.toHaveBeenCalled()
    expect(event.preventDefault).toHaveBeenCalledOnce()
  })

  it('ctrl+shift+z resolves to redo and marks the event handled', () => {
    const undo = vi.fn()
    const redo = vi.fn()
    registerCommand('undo', undo)
    registerCommand('redo', redo)
    const event = fakeKey('z', { ctrlKey: true, shiftKey: true })
    expect(dispatchKey(event)).toBe(true)
    expect(redo).toHaveBeenCalledOnce()
    expect(undo).not.toHaveBeenCalled()
    expect(event.preventDefault).toHaveBeenCalledOnce()
  })

  it('p key dispatches toggle_plane_visibility outside sketch mode', () => {
    const handler = vi.fn()
    registerCommand('toggle_plane_visibility', handler)
    dispatchKey(fakeKey('p'))
    expect(handler).toHaveBeenCalledOnce()
  })

  it('p key dispatches toggle_plane_visibility in sketch mode', () => {
    useSketchEditorStore.getState().setActiveFeatureId('feat-1')
    const handler = vi.fn()
    registerCommand('toggle_plane_visibility', handler)
    dispatchKey(fakeKey('p'))
    expect(handler).toHaveBeenCalledOnce()
  })

  it('e dispatches add_extrude in feature mode and apply_equal_length in sketch mode', () => {
    const addExtrude = vi.fn()
    const equal = vi.fn()
    registerCommand('add_extrude', addExtrude)
    registerCommand('apply_equal_length', equal)

    useSketchEditorStore.getState().setActiveFeatureId(null)
    expect(dispatchKey(fakeKey('e'))).toBe(true)
    expect(addExtrude).toHaveBeenCalledOnce()
    expect(equal).not.toHaveBeenCalled()

    useSketchEditorStore.getState().setActiveFeatureId('feat-1')
    expect(dispatchKey(fakeKey('e'))).toBe(true)
    expect(equal).toHaveBeenCalledOnce()
    expect(addExtrude).toHaveBeenCalledOnce()
  })

  it('Enter finishes the drawing gesture only while a sketch is edited', () => {
    const finish = vi.fn()
    registerCommand('finish_draw', finish)
    // Outside the sketch editor Enter belongs to whatever control has focus:
    // the sketch-only scope must leave it alone.
    expect(dispatchKey(fakeKey('Enter'))).toBe(false)
    expect(finish).not.toHaveBeenCalled()

    useSketchEditorStore.getState().setActiveFeatureId('feat-1')
    const event = fakeKey('Enter')
    expect(dispatchKey(event)).toBe(true)
    expect(finish).toHaveBeenCalledOnce()
    expect(event.preventDefault).toHaveBeenCalledOnce()
  })

  it('in the assembly editor, ctrl+y and backspace reach the shared redo and delete handlers', () => {
    useEditorModeStore.getState().setActiveEditor('assembly')
    const redo = vi.fn()
    const deleteSelected = vi.fn()
    registerCommand('redo', redo)
    registerCommand('delete_selected', deleteSelected)
    expect(dispatchKey(fakeKey('y', { ctrlKey: true }))).toBe(true)
    expect(dispatchKey(fakeKey('Backspace'))).toBe(true)
    expect(redo).toHaveBeenCalledOnce()
    expect(deleteSelected).toHaveBeenCalledOnce()
  })

  it('assembly does not fall through to part keys for l and h', () => {
    useEditorModeStore.getState().setActiveEditor('assembly')
    const line = vi.fn()
    const horizontal = vi.fn()
    registerCommand('set_tool_line', line)
    registerCommand('apply_horizontal', horizontal)
    expect(resolveKeybinding('l', 'part', false)?.command).toBe('set_tool_line')
    expect(resolveKeybinding('h', 'part', false)?.command).toBe('apply_horizontal')
    const eL = fakeKey('l')
    const eH = fakeKey('h')
    expect(dispatchKey(eL)).toBe(false)
    expect(dispatchKey(eH)).toBe(false)
    expect(eL.preventDefault).not.toHaveBeenCalled()
    expect(eH.preventDefault).not.toHaveBeenCalled()
    expect(line).not.toHaveBeenCalled()
    expect(horizontal).not.toHaveBeenCalled()
  })

  it('drawing dispatches its own keys: p is start_projected_view and d is start_dimension', () => {
    useEditorModeStore.getState().setActiveEditor('drawing')
    const projected = vi.fn()
    const dimension = vi.fn()
    const addExtrude = vi.fn()
    registerCommand('start_projected_view', projected)
    registerCommand('start_dimension', dimension)
    registerCommand('add_extrude', addExtrude)
    expect(resolveKeybinding('p', 'drawing', false)?.command).toBe('start_projected_view')
    expect(resolveKeybinding('d', 'drawing', false)?.command).toBe('start_dimension')
    expect(dispatchKey(fakeKey('p'))).toBe(true)
    expect(dispatchKey(fakeKey('d'))).toBe(true)
    expect(dispatchKey(fakeKey('e'))).toBe(false)
    expect(projected).toHaveBeenCalledOnce()
    expect(dimension).toHaveBeenCalledOnce()
    expect(addExtrude).not.toHaveBeenCalled()
  })

  it('ctrl+c and ctrl+v dispatch nothing and never preventDefault in any editor', () => {
    const editors = ['part', 'assembly', 'drawing', null] as const
    for (const editor of editors) {
      useEditorModeStore.getState().setActiveEditor(editor)
      for (const inSketch of editor === 'part' ? [false, true] : [false]) {
        useSketchEditorStore.getState().setActiveFeatureId(inSketch ? 'feat-1' : null)
        for (const key of ['c', 'v']) {
          expect(resolveKeybinding(`ctrl+${key}`, editor, inSketch)).toBeUndefined()
          const event = fakeKey(key, { ctrlKey: true })
          expect(dispatchKey(event)).toBe(false)
          expect(event.preventDefault).not.toHaveBeenCalled()
        }
      }
    }
  })
})
