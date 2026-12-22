import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Layout } from './components/Layout'
import { DashboardPage } from './pages/DashboardPage'
import { GoLivePage } from './pages/GoLivePage'
import { PilotPage } from './pages/PilotPage'
import { RecordDemoPage } from './pages/RecordDemoPage'
import { RunOfShowPage } from './pages/RunOfShowPage'
import { WhatsAppDemoPage } from './pages/WhatsAppDemoPage'
import { BusinessProvider } from './store/BusinessContext'
import { DemoProvider } from './store/DemoContext'
import { lazy, Suspense } from 'react'
import { LEGACY_PATHS, legacyTarget } from './legacyRoutes'

// Tenant ids only (JSON named export; the rest of each file is tree-shaken out of the main bundle)
const KNOWN_TENANTS = new Set(Object.values(import.meta.glob('../config/tenants/*.json', { eager: true, import: 'id' })))

const OnboardPage = lazy(() => import('./mvp/OnboardPage'))
const ReceptionistPage = lazy(() => import('./mvp/ReceptionistPage'))
const OwnerPage = lazy(() => import('./mvp/OwnerPage'))
const SaasDashboardPage = lazy(() => import('./mvp/SaasDashboardPage'))
const FrontDesk = lazy(() => import('./frontdesk/FrontDesk'))
const ConsoleApp = lazy(() => import('./console/ConsoleApp'))
const LoginRoute = lazy(() => import('./console/ConsoleApp').then((m) => ({ default: m.LoginRoute })))
const loading = <div style={{ padding: 24, font: '14px system-ui', color: '#8d8c87' }}>Loading…</div>

function ConsoleRoute() {
  return (
    <Suspense fallback={loading}>
      <ConsoleApp />
    </Suspense>
  )
}

/** Every old public link (LinkedIn, website) lands on the new console; see src/legacyRoutes.ts */
function LegacyRedirect() {
  const { pathname, search } = useLocation()
  return <Navigate to={legacyTarget(pathname, search, (id) => KNOWN_TENANTS.has(id)) ?? '/app'} replace />
}

export default function App() {
  return (
    <BusinessProvider>
      <DemoProvider>
        <Routes>
          <Route path="/login" element={<Suspense fallback={loading}><LoginRoute /></Suspense>} />
          {/* Self-serve MVP (Phase 1) */}
          <Route path="/onboard" element={<Suspense fallback={loading}><OnboardPage /></Suspense>} />
          <Route path="/r/:slug" element={<Suspense fallback={loading}><ReceptionistPage /></Suspense>} />
          <Route path="/dashboard" element={<Suspense fallback={loading}><SaasDashboardPage /></Suspense>} />
          <Route path="/owner/:slug" element={<Suspense fallback={loading}><OwnerPage /></Suspense>} />
          <Route path="/app" element={<Suspense fallback={loading}><FrontDesk /></Suspense>} />
          <Route path="/app/:tenantId" element={<ConsoleRoute />} />
          <Route path="/app/:tenantId/:section" element={<ConsoleRoute />} />
          <Route path="/app/:tenantId/:section/:callId" element={<ConsoleRoute />} />
          {LEGACY_PATHS.map((p) => <Route key={p} path={p} element={<LegacyRedirect />} />)}
          {/* Old demo kept reachable but unlinked */}
          <Route path="/legacy" element={<Layout />}>
            <Route path="dashboard" element={<DashboardPage />} />
            <Route path="whatsapp-demo" element={<WhatsAppDemoPage />} />
            <Route path="go-live" element={<GoLivePage />} />
            <Route path="pilot" element={<PilotPage />} />
            <Route path="run-of-show" element={<RunOfShowPage />} />
            <Route path="record-demo" element={<RecordDemoPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/app" replace />} />
        </Routes>
      </DemoProvider>
    </BusinessProvider>
  )
}
