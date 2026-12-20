import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout.jsx';
import { RequireAuth } from './auth/RequireAuth.jsx';
import { PublicEventsPage } from './pages/PublicEventsPage.jsx';
import { EventDetailPage } from './pages/EventDetailPage.jsx';
import { LoginPage, SignupPage } from './pages/AuthPages.jsx';
import { ParticipantDashboardPage } from './pages/ParticipantDashboardPage.jsx';
import { OrganizerDashboardPage } from './pages/OrganizerDashboardPage.jsx';
import { NotFoundPage } from './pages/NotFoundPage.jsx';
import { Loading } from './components/QueryState.jsx';

// Heavy pages (charts, camera scanner) are code-split.
const EventEditorPage = lazy(() => import('./pages/EventEditorPage.jsx').then((m) => ({ default: m.EventEditorPage })));
const RegistrationManagerPage = lazy(() => import('./pages/RegistrationManagerPage.jsx').then((m) => ({ default: m.RegistrationManagerPage })));
const StaffEventsPage = lazy(() => import('./pages/CheckinConsolePage.jsx').then((m) => ({ default: m.StaffEventsPage })));
const CheckinConsolePage = lazy(() => import('./pages/CheckinConsolePage.jsx').then((m) => ({ default: m.CheckinConsolePage })));
const AdminConsolePage = lazy(() => import('./pages/AdminConsolePage.jsx').then((m) => ({ default: m.AdminConsolePage })));
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage.jsx').then((m) => ({ default: m.AnalyticsPage })));

const ORGANIZER = ['ORGANIZER', 'ADMIN'];

export function App() {
  return (
    <Suspense fallback={<Loading />}>
      <Routes>
      <Route element={<Layout />}>
        <Route index element={<PublicEventsPage />} />
        <Route path="events/:id" element={<EventDetailPage />} />
        <Route path="login" element={<LoginPage />} />
        <Route path="signup" element={<SignupPage />} />
        <Route path="me" element={<RequireAuth><ParticipantDashboardPage /></RequireAuth>} />
        <Route path="organizer" element={<RequireAuth roles={ORGANIZER}><OrganizerDashboardPage /></RequireAuth>} />
        <Route path="organizer/events/new" element={<RequireAuth roles={['ORGANIZER']}><EventEditorPage /></RequireAuth>} />
        <Route path="organizer/events/:id/edit" element={<RequireAuth roles={ORGANIZER}><EventEditorPage /></RequireAuth>} />
        <Route path="organizer/events/:id/registrations" element={<RequireAuth roles={ORGANIZER}><RegistrationManagerPage /></RequireAuth>} />
        <Route path="organizer/events/:id/analytics" element={<RequireAuth roles={ORGANIZER}><AnalyticsPage /></RequireAuth>} />
        <Route path="staff" element={<RequireAuth roles={['STAFF', ...ORGANIZER]}><StaffEventsPage /></RequireAuth>} />
        <Route path="staff/events/:id" element={<RequireAuth roles={['STAFF', ...ORGANIZER]}><CheckinConsolePage /></RequireAuth>} />
        <Route path="admin" element={<RequireAuth roles={['ADMIN']}><AdminConsolePage /></RequireAuth>} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
      </Routes>
    </Suspense>
  );
}
