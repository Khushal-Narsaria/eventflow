import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './AuthProvider.jsx';
import { Loading } from '../components/QueryState.jsx';

/**
 * Route guard for UX only: it hides pages a user cannot use. The API enforces every
 * permission server-side; this is never the authorization boundary.
 */
export function RequireAuth({ roles, children }) {
  const auth = useAuth();
  const location = useLocation();
  if (auth.status === 'loading') return <Loading label="Checking your session" />;
  if (auth.status !== 'authenticated') return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (roles && !roles.some((r) => auth.roles.includes(r)))
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <h1 className="text-xl font-semibold">Not available for your account</h1>
        <p className="mt-2 text-slate-600">This area needs the {roles.join(' or ').toLowerCase()} role.</p>
      </div>
    );
  return children;
}
