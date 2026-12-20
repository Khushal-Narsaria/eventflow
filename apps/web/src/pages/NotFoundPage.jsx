import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-md py-16 text-center">
      <h1 className="text-2xl font-bold">Page not found</h1>
      <p className="mt-2 text-slate-600">The page you requested does not exist or you do not have access to it.</p>
      <Link to="/" className="btn-primary mt-6">Back to events</Link>
    </div>
  );
}
