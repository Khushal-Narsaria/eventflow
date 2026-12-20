import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider.jsx';

const linkClass = ({ isActive }) =>
  `rounded-md px-3 py-2 text-sm font-medium ${isActive ? 'bg-brand-50 text-brand-700' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}`;

export function Layout() {
  const auth = useAuth();
  const navigate = useNavigate();
  const links = [{ to: '/', label: 'Events', end: true }];
  if (auth.status === 'authenticated') links.push({ to: '/me', label: 'My tickets' });
  if (auth.hasRole('ORGANIZER') || auth.hasRole('ADMIN')) links.push({ to: '/organizer', label: 'Organizer' });
  if (auth.hasRole('STAFF')) links.push({ to: '/staff', label: 'Check-in' });
  if (auth.hasRole('ADMIN')) links.push({ to: '/admin', label: 'Admin' });

  return (
    <div className="min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2">
        Skip to content
      </a>
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <NavLink to="/" className="flex items-center gap-2 text-lg font-bold text-slate-900">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand-600 text-white" aria-hidden="true">
              E
            </span>
            EventFlow
          </NavLink>
          <nav aria-label="Main" className="flex flex-wrap items-center gap-1">
            {links.map((l) => (
              <NavLink key={l.to} to={l.to} end={l.end} className={linkClass}>
                {l.label}
              </NavLink>
            ))}
          </nav>
          <div className="flex items-center gap-2 text-sm">
            {auth.status === 'authenticated' ? (
              <>
                <span className="hidden text-slate-600 sm:inline">{auth.user.display_name}</span>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={async () => {
                    await auth.logout();
                    navigate('/');
                  }}
                >
                  Sign out
                </button>
              </>
            ) : (
              <>
                <NavLink to="/login" className="btn-ghost">
                  Sign in
                </NavLink>
                <NavLink to="/signup" className="btn-primary">
                  Create account
                </NavLink>
              </>
            )}
          </div>
        </div>
      </header>
      <main id="main" className="mx-auto max-w-6xl px-4 py-8">
        <Outlet />
      </main>
      <footer className="border-t border-slate-200 py-6 text-center text-xs text-slate-500">
        EventFlow demo · fictional people and events · QR tickets are bearer credentials, not proof of identity
      </footer>
    </div>
  );
}
