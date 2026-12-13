import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { ThemeProvider, createTheme } from '@mui/material/styles'
import CssBaseline from '@mui/material/CssBaseline'
import '@fontsource/roboto/400.css'
import '@fontsource/roboto/500.css'
// The cube gizmo paints its face labels with `bold` (700) via canvas fillText.
// Without a declared 700 face the browser would synthesise bold from Medium,
// which smears at the gizmo's 10px. Self-hosted through the package, same as
// the others -- no external reference.
import '@fontsource/roboto/700.css'
import '@fontsource/roboto-mono/400.css'
import '@fontsource/material-icons/index.css'
import '@fontsource/material-icons-outlined/index.css'
// The design tokens first, so every sheet after it (index.css, then each
// component's) reads one defined set.
import '@/components/shared/tokens.css'
import '@/index.css'
import '@/styles/chromeSelection.css'
import App from '@/App'
import { initializeTools } from '@/tools'
import { preloadViewportLabelFont } from '@/components/Viewport/labelFont'
import { preloadEnvironmentMap } from '@/components/Viewport/envMap'
import { preloadIconFonts } from '@/components/shared/iconFonts'
import { startBootAssetPreload } from '@/stores/bootAssets'
import { ToastProvider } from '@/contexts/ToastContext'
import { useStoragePersistenceStore } from '@/stores/storagePersistenceStore'
import { syncViewOptionsFromPreferences } from '@/stores/viewOptionsStore'
import { installGlobalErrorHandlers } from '@/recovery/globalErrors'
import { installHotUpdateTracking } from '@/recovery/hotUpdates'
import { warmSolverWorker } from '@/kernel/worker/solverClient'
import { warmAnchorSolverWorker } from '@/kernel/worker/anchorSolverClient'
import { ensurePartLoadWasm } from '@/persistence/partWasm'

// The toast's close button is the one MUI control in the app. Its keyboard
// focus pulses a ripple, MUI's focus ring; off, like every ring (index.css).
const theme = createTheme({
  palette: { mode: 'dark', background: { default: '#111' } },
  components: { MuiIconButton: { defaultProps: { disableFocusRipple: true } } },
})

initializeTools()
// Uncaught throws and unhandled rejections become local crash reports (stack,
// build, doc snapshot, mutation tail); the worker clients report their own
// traps the same way. Never removed: the app installs this for its lifetime.
installGlobalErrorHandlers()
// Remember the dev server's hot updates (a no-op and folded out of a production
// build). A crash right after one is told apart by the editor boundary and
// reloads the page instead of remounting the tree the swap tore.
installHotUpdateTracking(import.meta.hot)
// Read the storage grant, do not ask for it. Until it is granted the browser
// may evict the whole library under disk pressure, which is what the
// disclaimer's storage paragraph reports; asking can prompt, so that waits for
// the acknowledgement click.
useStoragePersistenceStore.getState().ensureChecked()
// Off the gesture on purpose: the first 3D label to mount would otherwise
// suspend the whole Canvas on the font fetch. See preloadViewportLabelFont.
preloadViewportLabelFont()
// Fetch the viewport's environment map and the icon fonts behind the splash,
// which waits for them (bounded), so the first page neither paints icons as
// their ligature words nor lights the first viewport late.
startBootAssetPreload([preloadEnvironmentMap, preloadIconFonts])
// Spawn both solver workers now: each starts its wasm load on spawn (OCC and
// the sketch solver in one, the mate solver in the other), so the kernel is
// compiled by the time the first document opens instead of after it.
warmSolverWorker()
warmAnchorSolverWorker()
// The part and assembly load gate is Rust. Start the document package now so
// the first stored document finds it installed; a page that needs it awaits
// the same promise, so an early open is ordered rather than racing.
void ensurePartLoadWasm()

// Before the first render, so the viewport's first frame already uses the
// stored browser preference (orbit about the cursor) rather than flashing the
// default. The document's own viewer options are published when it opens.
syncViewOptionsFromPreferences()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <ToastProvider>
        <BrowserRouter basename={import.meta.env.BASE_URL}>
          <App />
        </BrowserRouter>
      </ToastProvider>
    </ThemeProvider>
  </StrictMode>,
)
