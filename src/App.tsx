import { lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { AuthProvider, useAuth } from './lib/auth'
import { I18nProvider } from './lib/i18n'
import { ThemeProvider } from './lib/theme'
import { ToastProvider } from './lib/toast'
import { QueueProvider } from './lib/queue'
import { ExportProvider } from './lib/exports'
import { Spinner } from './components/ui'
import Layout from './components/Layout'
import ErrorBoundary from './components/ErrorBoundary'
import Login from './screens/Login'
import { BackgroundKeeper } from './lib/background'

// Écrans chargés à la demande (bundle initial plus léger).
const Gallery = lazy(() => import('./screens/Gallery'))
const Shared = lazy(() => import('./screens/Shared'))
const Docs = lazy(() => import('./screens/Docs'))
const SharedDocs = lazy(() => import('./screens/SharedDocs'))
const Upload = lazy(() => import('./screens/Upload'))
const Inbox = lazy(() => import('./screens/Inbox'))
const Settings = lazy(() => import('./screens/Settings'))
const Trash = lazy(() => import('./screens/Trash'))
const Backup = lazy(() => import('./screens/Backup'))
const Viewer = lazy(() => import('./screens/Viewer'))
const ResetPassword = lazy(() => import('./screens/ResetPassword'))
const Duplicates = lazy(() => import('./screens/Duplicates'))
const FixDates = lazy(() => import('./screens/FixDates'))
const Exports = lazy(() => import('./screens/Exports'))
const Logs = lazy(() => import('./screens/Logs'))
const Sent = lazy(() => import('./screens/Sent'))
const FreeSpace = lazy(() => import('./screens/FreeSpace'))
const PhonePicker = lazy(() => import('./screens/PhonePicker'))
const Tasks = lazy(() => import('./screens/Tasks'))
const TaskDetail = lazy(() =>
  import('./screens/Tasks').then((m) => ({ default: m.TaskDetail })),
)

function Loader() {
  return (
    <div className="flex h-full items-center justify-center text-[var(--color-muted)]">
      <Spinner />
    </div>
  )
}

function Gate() {
  const { session, loading, recovery } = useAuth()
  if (loading) return <Loader />
  // Lien de réinitialisation arrivé mais aucune session ouverte: le jeton a
  // expiré (1h) ou a déjà servi. Sans ce cas, on retombait sur le formulaire
  // de connexion sans un mot d'explication, et l'écran semblait inexistant.
  if (recovery && !session) return <Login expiredRecovery />
  if (!session) return <Login />
  // Lien valide: nouveau mot de passe obligatoire avant d'entrer.
  if (recovery)
    return (
      <Suspense fallback={<Loader />}>
        <ResetPassword />
      </Suspense>
    )
  return (
    <QueueProvider>
      <ExportProvider>
        {/* Service Android d'arrière-plan + pastille de progression */}
        <BackgroundKeeper />
        <Suspense fallback={<Loader />}>
          <AppRoutes />
        </Suspense>
      </ExportProvider>
    </QueueProvider>
  )
}

function AppRoutes() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={<Gallery />} />
        <Route path="/shared" element={<Shared />} />
        <Route path="/docs" element={<Docs />} />
        <Route path="/shared/docs" element={<SharedDocs />} />
        <Route path="/upload" element={<Upload />} />
        <Route path="/inbox" element={<Inbox />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/trash" element={<Trash />} />
        <Route path="/backup" element={<Backup />} />
        <Route path="/duplicates" element={<Duplicates />} />
        <Route path="/dates" element={<FixDates />} />
        <Route path="/exports" element={<Exports />} />
        <Route path="/logs" element={<Logs />} />
        <Route path="/tasks" element={<Tasks />} />
        <Route path="/sent" element={<Sent />} />
        <Route path="/free" element={<FreeSpace />} />
        <Route path="/pick" element={<PhonePicker />} />
        <Route path="/tasks/:id" element={<TaskDetail />} />
      </Route>
      {/* Visionneuse plein écran (hors layout) */}
      <Route path="/view/:scope/:id" element={<Viewer />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

export default function App() {
  return (
    // AuthProvider est au-dessus: I18nProvider lit la langue du profil.
    <ErrorBoundary>
      <ThemeProvider>
      <ToastProvider>
      <AuthProvider>
        <I18nProvider>
          <BrowserRouter>
            <Gate />
          </BrowserRouter>
        </I18nProvider>
      </AuthProvider>
      </ToastProvider>
      </ThemeProvider>
    </ErrorBoundary>
  )
}
