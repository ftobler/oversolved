import { lazy, Suspense } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
import DisclaimerDialog from '@/components/dialogs/DisclaimerDialog'
import SplashScreen from '@/components/SplashScreen'
import { TooltipLayer } from '@/components/shared/TooltipLayer'
import { KernelFailureDialog } from '@/components/shared/FailurePanel'
import { useKernelReady } from '@/hooks/useKernelReady'
import Workspaces from '@/pages/Workspaces'
import WorkspacePage from '@/pages/WorkspacePage'
import Docs from '@/pages/Docs'
import Registry from '@/pages/Registry'
import Features from '@/pages/Features'
import Expressions from '@/pages/Expressions'
import Icons from '@/pages/Icons'
import Licenses from '@/pages/Licenses'
import CrashReports from '@/pages/CrashReports'
import '@/components/shared/buttons.css'

// DEV is a build-time constant, so the production build folds this to null
// and drops the gallery chunk, the study files and its route with it.
const UiStyleLit = import.meta.env.DEV ? lazy(() => import('@/pages/uiStyleLit/UiStyleLit')) : null
const BrandStudy = import.meta.env.DEV ? lazy(() => import('@/pages/brand/Brand')) : null

function App() {
  const kernelReady = useKernelReady()
  return (
    <>
      {/* Route-independent: the welcome/disclaimer popup must greet a visitor
          no matter which page they land on. */}
      <DisclaimerDialog />
      <SplashScreen />
      <TooltipLayer />
      {kernelReady && (
      <Routes>
        {/* The workspace grid is the app: every visit lands on it, reading this
            browser's IndexedDB. There is no session and nothing to sign in to,
            so there is no wall and no account route. */}
        <Route path="/" element={<Navigate to="/workspaces" replace />} />
        <Route path="/workspaces" element={<Workspaces />} />
        <Route path="/workspaces/:workspaceId" element={<WorkspacePage />} />
        <Route path="/workspaces/:workspaceId/entries/:entryId" element={<WorkspacePage />} />
        {/* Old links are redirected, not served: the document route was the
            single-document library and there is no live route by that name any
            more. */}
        <Route path="/documents" element={<Navigate to="/workspaces" replace />} />
        <Route path="/documents/:uuid" element={<Navigate to="/workspaces" replace />} />
        {/* Docs is a shell around reference pages. Bare /docs has no content of
            its own, so it redirects to the first page rather than rendering the
            sidebar beside an empty pane. */}
        <Route path="/docs" element={<Docs />}>
          <Route index element={<Navigate to="/docs/registry" replace />} />
          <Route path="registry" element={<Registry />} />
          <Route path="features" element={<Features />} />
          <Route path="expressions" element={<Expressions />} />
          <Route path="variables" element={<Navigate to="/docs/expressions" replace />} />
          <Route path="icons" element={<Icons />} />
          <Route path="licenses" element={<Licenses />} />
          {/* The local crash reports: read, export for a bug report, delete. */}
          <Route path="crash-reports" element={<CrashReports />} />
        </Route>
        {/* The docs area answered to /help until it was renamed. Bookmarks and
            the shipped disclaimer outlive a rename, so the old path redirects
            rather than 404s. */}
        <Route path="/help" element={<Navigate to="/docs" replace />} />
        <Route path="/help/registry" element={<Navigate to="/docs/registry" replace />} />
        {/* The design study galleries, one per design/<study> folder, for
            `vite dev` only. */}
        {UiStyleLit && (
          <Route path="/ui-style-lit" element={<Suspense fallback={null}><UiStyleLit /></Suspense>} />
        )}
        {BrandStudy && (
          <Route path="/brand" element={<Suspense fallback={null}><BrandStudy /></Suspense>} />
        )}
      </Routes>
      )}
      {/* Route-independent: a kernel trap or an uncaught error is fatal wherever
          it happens, so the one failure surface mounts above the route tree. */}
      <KernelFailureDialog />
    </>
  )
}

export default App
