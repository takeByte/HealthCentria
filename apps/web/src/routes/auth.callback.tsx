import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { PublicHeader } from '../components/public-header';
import { AuthError, completeGoogleLogin, type SignIn } from '../lib/auth';
import { destination, screenPath } from '../lib/navigation';

export const Route = createFileRoute('/auth/callback')({
  component: GoogleCallback,
});

/** Google's code works once, so React's double effect must share one request. */
let inFlight: { query: string; result: Promise<SignIn> } | null = null;

function finishOnce(query: string): Promise<SignIn> {
  if (inFlight?.query !== query) {
    const params = new URLSearchParams(query);
    inFlight = {
      query,
      result: completeGoogleLogin({
        code: params.get('code'),
        state: params.get('state'),
        error: params.get('error'),
      }),
    };
  }
  return inFlight.result;
}

function GoogleCallback() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    finishOnce(window.location.search)
      .then(({ links }) => {
        if (cancelled) return;
        // BUSINESS LOGIC: the API names the next screen. `replace` also drops
        // the one-time code from the history.
        return navigate({ to: destination(links.next?.screen), replace: true });
      })
      .catch((err) => {
        // Drop the code and state from the address bar so they are not left
        // visible or copied along with the URL after a failed sign-in.
        window.history.replaceState(window.history.state, '', window.location.pathname);
        // The API words every Google failure; show its message.
        if (!cancelled) setError(err instanceof AuthError ? err.message : 'Sign-in failed. Please try again.');
      });
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  return (
    <>
      <PublicHeader />
      <div className="relative flex min-h-[calc(100vh-4rem)] items-center justify-center px-4 py-10">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10 bg-[linear-gradient(135deg,var(--palette-veil)_0%,var(--palette-veil)_55%,#f0fdf4_100%)]"
        />
        <section className="w-full max-w-[420px] rounded-2xl border border-slate-200/70 bg-white p-6 text-center shadow-[0_8px_30px_rgba(15,60,90,0.08)] sm:p-8">
          <p className="text-sm font-medium text-[var(--brand-deep)]">HealthCentria</p>
          {error ? (
            <>
              <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">Sign-in failed</h1>
              <p role="alert" className="mt-3 rounded-xl bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
                {error}
              </p>
              <Link
                to={screenPath('login')}
                className="mt-5 inline-flex h-11 w-full items-center justify-center rounded-xl bg-gradient-to-r from-[var(--brand-bright)] to-[var(--brand-deep)] text-base font-medium text-white active:scale-[0.97]"
              >
                Back to log in
              </Link>
            </>
          ) : (
            <>
              <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">Signing you in…</h1>
              <p className="mt-2 flex items-center justify-center gap-2 text-sm text-slate-600">
                <LoaderCircle size={18} className="animate-spin" aria-hidden />
                Verifying your Google account
              </p>
            </>
          )}
        </section>
      </div>
    </>
  );
}
