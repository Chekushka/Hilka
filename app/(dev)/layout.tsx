import { notFound } from 'next/navigation';

// Decided per request, so the answer is a real 404 and not a page built without VERCEL_ENV.
export const dynamic = 'force-dynamic';

/**
 * Development surfaces are not part of the product: on the live site they do
 * not exist. Preview deployments, CI and local runs keep them — the runner's
 * integration tests drive Python through `/runner`.
 */
export default function DevLayout({ children }: { children: React.ReactNode }) {
  if (process.env.VERCEL_ENV === 'production') notFound();
  return children;
}
