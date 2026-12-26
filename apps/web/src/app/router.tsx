import { createBrowserRouter, Navigate, RouterProvider } from 'react-router-dom';
import { lazy, Suspense } from 'react';

const Workspace = lazy(() =>
  import('./Workspace').then((module) => ({ default: module.Workspace })),
);
const LoginPage = lazy(() =>
  import('../features/auth/LoginPage').then((module) => ({ default: module.LoginPage })),
);

const router = createBrowserRouter([
  { path: '/', element: <Navigate to="/budget" replace /> },
  { path: '/login', element: <LoginPage /> },
  { path: '/chat', element: <Workspace /> },
  { path: '/accounts', element: <Workspace /> },
  { path: '/transactions', element: <Workspace /> },
  { path: '/budget', element: <Workspace /> },
  { path: '/review', element: <Workspace /> },
  { path: '/obligations', element: <Workspace /> },
  { path: '/settings', element: <Workspace /> },
  { path: '/gmail', element: <Workspace /> },
  {
    path: '*',
    element: (
      <main>
        <h1>Page not found</h1>
        <a href="/budget">Return to Prudelo</a>
      </main>
    ),
  },
]);

export function AppRouter() {
  return (
    <Suspense fallback={<main role="status">Opening Prudelo…</main>}>
      <RouterProvider router={router} />
    </Suspense>
  );
}
