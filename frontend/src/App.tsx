import { lazy, Suspense } from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { useAuthStore } from '@/stores/auth'
import { platformAdminLogin } from '@/lib/vibePlatformRoutes'
import { useUiThemeRouteGuard } from '@/stores/uiTheme'
import { useShellFullscreenSync } from '@/stores/shellFullscreen'
import { Toaster } from '@/components/ui/toaster'
import { GlobalFileSourcePicker } from '@/components/GlobalFileSourcePicker'
import { CookieBanner } from '@/components/CookieBanner'
import { LegalConsentGate } from '@/components/LegalConsentGate'
import { LicenseGate } from '@/components/LicenseGate'
import { Loader2 } from '@/components/icons'
import AppErrorBoundary from '@/components/AppErrorBoundary'

import LandingPage from '@/pages/LandingPage'
import StudentJoinPage from '@/pages/StudentJoinPage'
import TeacherRequestPage from '@/pages/TeacherRequestPage'
import ActivatePage from '@/pages/ActivatePage'
import SchoolInvitePage from '@/pages/SchoolInvitePage'
import LegalDocPage from '@/pages/LegalDocPage'
import ResetPasswordPage from '@/pages/ResetPasswordPage'
import PrivacyPage from '@/pages/PrivacyPage'
import TermsPage from '@/pages/TermsPage'

const AdminDashboard = lazy(() => import('@/pages/admin/AdminDashboard'))
const TeacherDashboard = lazy(() => import('@/pages/teacher/TeacherDashboard'))
import { BackgroundAudioProvider } from '@/components/voice-lab/BackgroundAudio'
import { GlobalDictation } from '@/components/GlobalDictation'
const StudentDashboard = lazy(() => import('@/pages/student/StudentDashboard'))
const PublicCodingSitePage = lazy(() => import('@/pages/PublicCodingSitePage'))
const VibePlatformPage = lazy(() => import('@/pages/VibePlatformPage'))
const PublicTeacherbotChatPage = lazy(() => import('@/pages/PublicTeacherbotChatPage'))
const PublicLiveInteractionPage = lazy(() => import('@/pages/PublicLiveInteractionPage'))
const PublicSolidModelPage = lazy(() => import('@/pages/PublicSolidModelPage'))
const PublicArPage = lazy(() => import('@/pages/PublicArPage'))
const PublicWorkflowPage = lazy(() => import('@/pages/PublicWorkflowPage'))
const PublicDocumentPage = lazy(() => import('@/pages/PublicDocumentPage'))
const CallPage = lazy(() => import('@/pages/CallPage'))

function ProtectedRoute({ children, allowedRoles }: { children: React.ReactNode; allowedRoles: string[] }) {
  const { user, isAuthenticated } = useAuthStore()
  const { pathname } = useLocation()
  
  if (!isAuthenticated) {
    return <Navigate to={platformAdminLogin(pathname)} replace />
  }
  
  if (user && !allowedRoles.includes(user.role)) {
    return <Navigate to="/" replace />
  }
  
  return <>{children}</>
}

function App() {
  const { user, studentSession } = useAuthStore()
  const { pathname } = useLocation()
  useUiThemeRouteGuard(pathname)
  useShellFullscreenSync()
  
  const getDefaultRoute = (): string | null => {
    if (studentSession) return '/student'
    // Admins can also use the teaching product: keep that as their default
    // workspace and expose the admin panel as an explicit destination.
    if (user?.role === 'ADMIN') return '/teacher'
    if (user?.role === 'TEACHER') return '/teacher'
    // If not authenticated, we stay on the landing page
    return null 
  }
  
  return (
    <BackgroundAudioProvider>
      <AppErrorBoundary resetKey={pathname}>
      <Suspense fallback={<div className="min-h-screen flex items-center justify-center bg-slate-950"><Loader2 className="h-8 w-8 animate-spin text-white/70" /></div>}>
        <Routes>
          <Route path="/login" element={<LandingPage />} />
          <Route path="/join" element={<StudentJoinPage />} />
          <Route path="/privacy" element={<PrivacyPage />} />
          <Route path="/terms" element={<TermsPage />} />
          <Route path="/students/:slug" element={<PublicCodingSitePage />} />
          <Route path="/vibe/:platformId" element={<VibePlatformPage />} />
          <Route path="/bot/:token" element={<PublicTeacherbotChatPage />} />
          <Route path="/live/:token" element={<PublicLiveInteractionPage />} />
          <Route path="/3d/:token" element={<PublicSolidModelPage />} />
          <Route path="/ar" element={<PublicArPage />} />
          <Route path="/dataflow/:token" element={<PublicWorkflowPage />} />
          <Route path="/d/:token" element={<PublicDocumentPage />} />
          <Route path="/call" element={<CallPage />} />
          <Route path="/call/:code" element={<CallPage />} />
          <Route path="/teacher-request" element={<TeacherRequestPage />} />
          <Route path="/activate/:token" element={<ActivatePage />} />
          <Route path="/school-invite/:token" element={<SchoolInvitePage />} />
          <Route path="/legal/:key" element={<LegalDocPage />} />
          <Route path="/reset-password/:token" element={<ResetPasswordPage />} />
          
          <Route
            path="/admin/*"
            element={
              <ProtectedRoute allowedRoles={['ADMIN']}>
                <AdminDashboard />
              </ProtectedRoute>
            }
          />
          
          <Route
            path="/teacher/*"
            element={
              <ProtectedRoute allowedRoles={['TEACHER', 'ADMIN']}>
                <TeacherDashboard />
              </ProtectedRoute>
            }
          />
          
          <Route path="/student/*" element={<StudentDashboard />} />
          
          <Route 
            path="/" 
            element={
              getDefaultRoute() ? (
                <Navigate to={getDefaultRoute()!} replace />
              ) : (
                <LandingPage />
              )
            } 
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      </AppErrorBoundary>
      <LegalConsentGate />
      <LicenseGate />
      <Toaster />
      <CookieBanner />
      <GlobalDictation />
      <GlobalFileSourcePicker />
    </BackgroundAudioProvider>
  )
}

export default App
