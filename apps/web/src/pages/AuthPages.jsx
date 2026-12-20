import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider.jsx';
import { Field } from '../components/ui.jsx';
import { Notice } from '../components/QueryState.jsx';

function useAfterAuth() {
  const location = useLocation();
  const navigate = useNavigate();
  return () => navigate(location.state?.from || '/me', { replace: true });
}

export function LoginPage() {
  const auth = useAuth();
  const done = useAfterAuth();
  const [form, setForm] = useState({ email: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="mx-auto max-w-md">
      <h1 className="text-2xl font-bold">Sign in</h1>
      <p className="mt-1 text-sm text-slate-600">Demo accounts are listed in the project README.</p>
      <form
        className="card mt-6 space-y-4 p-6"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          setError(null);
          try {
            await auth.login(form);
            done();
          } catch (err) {
            setError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Notice tone="error">{error.status === 429 ? 'Too many attempts. Wait a minute and try again.' : error.message}</Notice>}
        <Field label="Email">
          {(p) => <input {...p} type="email" autoComplete="email" required className="input" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />}
        </Field>
        <Field label="Password">
          {(p) => <input {...p} type="password" autoComplete="current-password" required className="input" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />}
        </Field>
        <button type="submit" className="btn-primary w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <p className="text-center text-sm text-slate-600">
          New here? <Link to="/signup" className="font-medium text-brand-700 hover:underline">Create an account</Link>
        </p>
      </form>
    </div>
  );
}

export function SignupPage() {
  const auth = useAuth();
  const done = useAfterAuth();
  const [form, setForm] = useState({ display_name: '', email: '', password: '' });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const validate = () => {
    const e = {};
    if (!form.display_name.trim()) e.display_name = 'Enter your name';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.email)) e.email = 'Enter a valid email';
    if (form.password.length < 10) e.password = 'Use at least 10 characters';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  return (
    <div className="mx-auto max-w-md">
      <h1 className="text-2xl font-bold">Create a participant account</h1>
      <p className="mt-1 text-sm text-slate-600">We only collect your name and email.</p>
      <form
        noValidate
        className="card mt-6 space-y-4 p-6"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || !validate()) return;
          setBusy(true);
          setError(null);
          try {
            await auth.signup(form);
            done();
          } catch (err) {
            setError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        {error && <Notice tone="error">{error.message}</Notice>}
        <Field label="Name" error={errors.display_name}>
          {(p) => <input {...p} autoComplete="name" className="input" value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} />}
        </Field>
        <Field label="Email" error={errors.email}>
          {(p) => <input {...p} type="email" autoComplete="email" className="input" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />}
        </Field>
        <Field label="Password" error={errors.password} hint="At least 10 characters.">
          {(p) => <input {...p} type="password" autoComplete="new-password" className="input" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />}
        </Field>
        <button type="submit" className="btn-primary w-full" disabled={busy}>{busy ? 'Creating account…' : 'Create account'}</button>
        <p className="text-center text-sm text-slate-600">
          Already registered? <Link to="/login" className="font-medium text-brand-700 hover:underline">Sign in</Link>
        </p>
      </form>
    </div>
  );
}
