import { useEffect } from 'react'
import { Routes, Route, Navigate } from 'react-router-dom'
import { useAuthStore } from './store/authStore'
import { useSettingsStore } from './store/settingsStore'
import { settingsApi } from './services/api'
import LoginPage from './pages/LoginPage'
import DashboardPage from './pages/DashboardPage'
import DocumentsPage from './pages/DocumentsPage'
import ChatPage from './pages/ChatPage'
import AdminPage from './pages/AdminPage'
import ModelsPage from './pages/ModelsPage'
import WebSourcesPage from './pages/WebSourcesPage'
import CloudSyncPage from './pages/CloudSyncPage'
import ExtractionPage from './pages/ExtractionPage'
import LetterAssistPage from './pages/LetterAssistPage'
import DocGenPage from './pages/DocGenPage'
import ChangePasswordPage from './pages/ChangePasswordPage'
import SetupWizardPage from './pages/SetupWizardPage'
import TextCorrectorPage from './pages/TextCorrectorPage'
import AppLayout from './components/layout/AppLayout'
import SessionTimeoutManager from './components/SessionTimeoutManager'

function PrivateRoute({ children }: { children: React.ReactNode }) {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated)
  return isAuthenticated ? <>{children}</> : <Navigate to="/login" replace />
}

// Allows both central admin and division admin
function AdminRoute({ children }: { children: React.ReactNode }) {
  const user = useAuthStore((s) => s.user)
  if (!user) return <Navigate to="/login" replace />
  if (user.role !== 'admin' && user.role !== 'division_admin') return <Navigate to="/chat" replace />
  return <>{children}</>
}

// Central admin only (Models page)
function AdminOnlyRoute({ children }: { children: React.ReactNode }) {
  const user = useAuthStore((s) => s.user)
  if (!user) return <Navigate to="/login" replace />
  if (user.role !== 'admin') return <Navigate to="/chat" replace />
  return <>{children}</>
}

function RootRedirect() {
  const user = useAuthStore((s) => s.user)
  const isAdminLike = user?.role === 'admin' || user?.role === 'division_admin'
  return <Navigate to={isAdminLike ? '/dashboard' : '/chat'} replace />
}

export default function App() {
  const { setPublicSettings, setSettings } = useSettingsStore()
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated)

  // Load branding-only settings on startup — safe public endpoint, no auth required
  useEffect(() => {
    settingsApi.getPublic()
      .then(res => setPublicSettings(res.data))
      .catch(() => {/* keep defaults */})
  }, [])

  // Load full settings only after the user is authenticated
  useEffect(() => {
    if (!isAuthenticated) return
    settingsApi.get()
      .then(res => setSettings(res.data))
      .catch(() => {/* keep cached settings */})
  }, [isAuthenticated])

  return (
    <>
      {/* Global session timeout manager — renders a modal when session is about to expire */}
      {isAuthenticated && <SessionTimeoutManager />}

      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<Navigate to="/login" replace />} />

        {/* First-time admin model setup wizard */}
        <Route path="/setup" element={
          <PrivateRoute>
            <AdminRoute>
              <SetupWizardPage />
            </AdminRoute>
          </PrivateRoute>
        } />

        {/* Forced/voluntary password change — requires valid JWT */}
        <Route path="/change-password" element={
          <PrivateRoute>
            <ChangePasswordPage />
          </PrivateRoute>
        } />

        <Route
          path="/"
          element={
            <PrivateRoute>
              <AppLayout />
            </PrivateRoute>
          }
        >
          <Route index element={<RootRedirect />} />
          <Route path="dashboard" element={<AdminRoute><DashboardPage /></AdminRoute>} />
          <Route path="documents" element={<AdminRoute><DocumentsPage /></AdminRoute>} />
          <Route path="/web-sources" element={<AdminOnlyRoute><WebSourcesPage /></AdminOnlyRoute>} />
          <Route path="/cloud-sync" element={<AdminOnlyRoute><CloudSyncPage /></AdminOnlyRoute>} />
          <Route path="/extraction" element={<AdminOnlyRoute><ExtractionPage /></AdminOnlyRoute>} />
          <Route path="chat" element={<ChatPage />} />
          <Route path="chat/:sessionId" element={<ChatPage />} />
          <Route path="letter-assist" element={<LetterAssistPage />} />
          <Route path="letter-assist/:sessionId" element={<LetterAssistPage />} />
          <Route path="doc-gen" element={<DocGenPage />} />
          <Route path="text-corrector" element={<TextCorrectorPage />} />
          <Route path="models" element={<AdminOnlyRoute><ModelsPage /></AdminOnlyRoute>} />
          <Route
            path="admin"
            element={
              <AdminRoute>
                <AdminPage />
              </AdminRoute>
            }
          />
        </Route>
      </Routes>
    </>
  )
}
