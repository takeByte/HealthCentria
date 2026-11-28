import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';
import { LoaderCircle } from 'lucide-react';
import { ApiError, completeGoogleDriveConnect } from '../../lib/api';
import { flash } from '../../lib/flash';
import { destination, type ApiLinks } from '../../lib/navigation';

/** Google returns here after the Drive consent screen. */
export const Route = createFileRoute('/admin/google-drive/callback')({
  component: DriveCallback,
});

type Outcome = { message: string; tone: 'success' | 'error'; links: ApiLinks };

/** Google's code works once, so React's double effect must share one request. */
let inFlight: { query: string; result: Promise<Outcome> } | null = null;

function finishOnce(query: string): Promise<Outcome> {
  if (inFlight?.query !== query) {
    const params = new URLSearchParams(query);
    const value = (name: string) => params.get(name) ?? undefined;
    inFlight = {
      query,
      result: completeGoogleDriveConnect({
        code: value('code'),
        state: value('state'),
        error: value('error'),
      }).then(
        (r): Outcome => ({ message: r.message, tone: 'success', links: r._links }),
        (err: unknown): Outcome => ({
          message: err instanceof ApiError ? err.message : 'Could not connect Google Drive.',
          tone: 'error',
          links: (err instanceof ApiError ? (err.data?._links as ApiLinks | undefined) : undefined) ?? {},
        }),
      ),
    };
  }
  return inFlight.result;
}

function DriveCallback() {
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;
    void finishOnce(window.location.search).then(({ message, tone, links }) => {
      if (cancelled) return;
      flash(message, tone);
      // BUSINESS LOGIC: the API names the screen (and section) to show next.
      void navigate({
        to: destination(links.next?.screen, 'admin-settings'),
        hash: links.next?.anchor,
        replace: true,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  return (
    <main className="flex min-h-screen items-center justify-center gap-2 text-sm text-slate-600">
      <LoaderCircle size={18} className="animate-spin" aria-hidden />
      Connecting Google Drive…
    </main>
  );
}
