// This module exports one component (`Wrapper`) alongside plain helpers, which
// the Fast Refresh rule forbids. It is test-only and never enters the HMR graph,
// so the rule has nothing to protect here; splitting it would only cost every
// call site a second import.
/* eslint-disable react-refresh/only-export-components -- test-only module mixes the Wrapper component with helpers; it never enters the HMR graph */
/**
 * Shared test scaffolding for the React-level suites.
 *
 * Every block below used to be copy-pasted per test file (727 duplicated lines
 * across the 12 `Part.*.test.tsx` files), so a change to a mocked module's shape
 * meant twelve edits and, in practice, twelve slightly diverging copies.
 *
 * Note the calling convention for the `*MockModule` helpers: they RETURN a
 * module shape instead of calling `vi.mock` themselves. `vi.mock` is hoisted
 * above the imports by vitest's transform, so a helper invoked from the test
 * file's body would register its mock after the module under test was already
 * imported. Call them from inside an async factory instead, which vitest only
 * runs when the mocked module is first imported:
 *
 *   vi.mock('@/components/Viewport', async () =>
 *     (await import('@/__tests__/test-utils')).viewportMockModule())
 *
 * The plain helpers (`Wrapper`, `partDocStoreMock`) have no such constraint and
 * are imported normally.
 *
 * Because of that, a `vi.mock` factory reaching in here pulls this module's own
 * imports (MUI, ToastContext) into the graph before the module under test has
 * finished loading. Fine today; the day a suite needs to mock ToastContext, the
 * factories below have to move to a leaf file of their own.
 */
import React, { forwardRef, useImperativeHandle, type ReactNode } from 'react'
import { vi } from 'vitest'
import { ThemeProvider, createTheme } from '@mui/material/styles'
import CssBaseline from '@mui/material/CssBaseline'
import { ToastProvider } from '@/contexts/ToastContext'
import { backendBundle } from '@/adapters/backend'

const theme = createTheme()

/** The provider stack a page gets under `main.tsx`, minus the router. */
export function Wrapper({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <ToastProvider>{children}</ToastProvider>
    </ThemeProvider>
  )
}

/** An empty part, the content most Part page tests load. */
const EMPTY_PART_YAML = 'version: 1\nkind: part\nfeatures: []\n'

interface PartDocStoreOptions {
  // Raw YAML the store serves as the document body.
  content?: string
  name?: string
}

/**
 * Stubs the document store the Part page boots from: `load` answers with the
 * given YAML, and `save` / `rename` accept without persisting.
 *
 * The page reads its document straight out of IndexedDB, so a test could seed a
 * real fake-indexeddb instead. Spies are used because they are synchronous --
 * these suites stub inside a non-async `beforeEach` -- and because the returned
 * spies let a test assert on what the page tried to WRITE, which is the half
 * that matters for save behaviour.
 */
export function partDocStoreMock({
  content = EMPTY_PART_YAML,
  name = 'TestDoc',
}: PartDocStoreOptions = {}) {
  return {
    load: vi.spyOn(backendBundle.documents, 'load').mockResolvedValue({ kind: 'document', content, name }),
    save: vi.spyOn(backendBundle.documents, 'save').mockResolvedValue(undefined),
    rename: vi.spyOn(backendBundle.documents, 'rename').mockResolvedValue(undefined),
  }
}

/**
 * Module shape for `vi.mock('.../components/Viewport', ...)`: a component that
 * renders nothing but still answers the imperative handle the Part page drives
 * the camera through. Pass `handle` to swap in a spy the test can assert on;
 * keys absent from the default set (e.g. `cancelPendingFit`) only exist on the
 * mock when a test asks for them, so a page calling one unguarded stays visible
 * as a failure.
 */
export function viewportMockModule(handle: Record<string, unknown> = {}) {
  return {
    __esModule: true,
    default: forwardRef(function MockViewport(props: Record<string, unknown>, ref: React.Ref<unknown>) {
      useImperativeHandle(ref, () => ({
        // The real fit reports through `onSettled` on the attempt that lands;
        // the mock has no geometry, so it reports at once. Without this a page
        // that captures off the settled signal would never capture in a test.
        autoZoomToFit: (_force?: boolean, onSettled?: () => void) => { onSettled?.() },
        captureScreenshotForSaving: vi.fn(),
        alignCameraToFrame: vi.fn(),
        alignCameraToFace: vi.fn(),
        ...handle,
      }))
      // The real viewport hosts the bottom-right HUD (the cube with the view
      // options slot in its corner row) and the separate bottom-left readout
      // slot; render both so a page test can assert what was handed into them.
      return (
        <div>
          <div data-testid="viewport-hud">
            <div data-testid="viewport-hud-view-options">{props.viewOptions as ReactNode}</div>
          </div>
          <div data-testid="viewport-readout">{props.readout as ReactNode}</div>
        </div>
      )
    }),
  }
}

/**
 * Module shape for `vi.mock('.../hooks/usePartDoc', ...)`. UNLIKE
 * `viewportMockModule`, this one stubs EVERY field of the hook's return rather
 * than only what a test asks for: the Part page reads all of them on mount, so a
 * missing key is a crash, not a visible gap. `overrides` replaces the few a given
 * test actually drives (a doc, a spy it asserts on).
 *
 * `doc` is rebuilt per hook call, matching the object literal each inline copy
 * used to return. An override, by contrast, is shared by identity across renders
 * AND across `it()` blocks, so a test must never mutate one in place.
 *
 * The builtins come from the real module, so a mocked Part page cannot silently
 * disagree with production about what a fresh document starts with.
 */
export async function partDocMockModule(overrides: Record<string, unknown> = {}) {
  const { BUILTIN_FEATURE_DEFAULTS, BUILTIN_FEATURE_IDS } = await import('@/utils/builtins')
  const { usePartEditorStore } = await import('@/stores/partEditorStore')
  const { useEffect, useMemo } = await import('react')
  const emptyDoc = () => ({ version: 1, kind: 'part', features: [], part_style: {} })
  // The real hook always returns a map; the mock's default must too, and it must
  // keep one identity so the Part effect does not re-run on every render.
  const EMPTY_SOLVE_RESULTS: Record<string, unknown> = {}
  return {
    BUILTIN_FEATURE_DEFAULTS,
    BUILTIN_FEATURE_IDS,
    // The real usePartDoc/useSolver publish their session and solve facts into
    // partEditorStore; the mock must emulate that side effect or a mocked page
    // sees an empty store (the Sidebar mock reads bodies from it).
    usePartDoc: () => {
      // A function override lets a page test replace the solve map between
      // renders, which is how the callback effect's re-registration is driven.
      const supplied = typeof overrides.solveResults === 'function'
        ? (overrides.solveResults as () => unknown)()
        : overrides.solveResults
      const solveResults = supplied ?? EMPTY_SOLVE_RESULTS
      const value = useMemo(() => ({
      doc: emptyDoc(),
      docRef: { current: emptyDoc() },
      loading: false,
      error: null,
      setError: vi.fn(),
      bodies: {},
      pickBodies: {},
      solving: false,
      solveTime: null,
      solveError: null,
      setSolveError: vi.fn(),
      undoStack: [],
      redoStack: [],
      // The command specs read undo/redo availability and the created ids from
      // the session; the mock answers with the empty history its stacks show.
      // The recovery autosave attaches through subscribe (a no-op: a mocked
      // page never emits session events) and reads getDoc/isDirty from the
      // crash paths only.
      session: {
        historyEntries: () => ({ undo: [], redo: [] }),
        canUndo: () => false,
        canRedo: () => false,
        subscribe: () => () => {},
        getDoc: () => null,
        isDirty: () => false,
        // The handle-drag sink waits on the solve; a mocked page has none.
        idle: () => Promise.resolve(),
      },
      requestSolve: vi.fn(),
      handleMutation: vi.fn(),
      handleUndo: vi.fn(),
      handleRedo: vi.fn(),
      saveDoc: vi.fn(),
      renameDoc: vi.fn(),
      cloneDoc: vi.fn(),
      docName: 'Test Doc',
      setPickBoundary: vi.fn(),
      setRollbackPos: vi.fn(),
      startPreviewMode: vi.fn(),
      commitPreview: vi.fn(),
      cancelPreview: vi.fn(),
      startEditSession: vi.fn(),
      commitEditSession: vi.fn(),
      cancelEditSession: vi.fn(),
      commitMutationGroup: vi.fn(),
      beginPlacement: vi.fn(),
      commitPlacement: vi.fn(),
      cancelPlacement: vi.fn(),
      registerUndoTeardown: vi.fn(),
      registerInSessionUndo: vi.fn(),
      featureTimings: {},
      validation: null,
      pickStateReady: false,
      ...overrides,
      solveResults,
      }), [solveResults])
      useEffect(() => {
        const doc = value.doc as { features?: unknown[] } | null
        usePartEditorStore.getState().publishSession({
          doc: value.doc as never,
          features: (doc?.features ?? []) as never,
          undoStack: value.undoStack as never,
          redoStack: value.redoStack as never,
        })
        usePartEditorStore.getState().publishSolve({
          solveResults: value.solveResults as never,
          sketchFrames: {},
          parts: value.bodies as never,
          pickParts: value.pickBodies as never,
          worldStatus: value.pickStateReady ? 'editing' : 'full',
          sheets: {},
          featureTimings: value.featureTimings as never,
          validation: value.validation as never,
          // The mocked page has served its (mocked) solve; nothing in a page
          // suite reads the viewport's fit hold, which owns the marker.
          solveApplied: 1,
        })
      }, [value])
      return value
    },
  }
}

/**
 * Module shape for `vi.mock('.../components/layout/PartDocumentPanel', ...)`:
 * one row per body with a button that fires the page's body context menu, which
 * is the only part of the real navigator these tests reach through. The part
 * editor mounts the navigator as its left overlay (floating-panels phase 1);
 * it is no longer rendered through Sidebar.
 */
export async function partDocumentPanelMockModule() {
  const { usePartEditorStore } = await import('@/stores/partEditorStore')
  const { usePartEditorCallbacks } = await import('@/contexts/PartEditorContext')
  return {
    PartDocumentPanel: vi.fn(() => {
      const parts = usePartEditorStore(s => s.parts)
      const { onRightClick } = usePartEditorCallbacks()
      return (
        <div data-testid="document-panel">
          {Object.keys(parts || {}).map((partId: string) => (
            <div key={partId} data-testid={`body-${partId}`}>
              <button
                data-testid={`context-btn-${partId}`}
                onClick={(e: React.MouseEvent) => onRightClick([e.clientX, e.clientY], `body:${partId}`, 'parts')}
              >
                Context
              </button>
            </div>
          ))}
        </div>
      )
    }),
  }
}

interface MenuItem {
  label: string
  onClick: () => void
}

/**
 * Module shape for `vi.mock('.../components/dialogs/TileMenu', ...)`: the menu
 * flattened to plain buttons named by their labels, so a test clicks an item
 * by name or index without the grid's focus and keyboard handling.
 */
export function tileMenuMockModule() {
  return {
    default: vi.fn(({ items }: { items: MenuItem[] }) => (
      <div data-testid="context-menu">
        {items.map((item: MenuItem, i: number) => (
          <button key={i} data-testid={`menu-item-${i}`} onClick={() => item.onClick()}>
            {item.label}
          </button>
        ))}
      </div>
    )),
  }
}
