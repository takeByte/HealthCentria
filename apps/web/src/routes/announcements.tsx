import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { Megaphone, Radio } from 'lucide-react';
import { AnnouncementFeed, AnnouncementFeedSkeleton } from '../components/announcement-feed';
import { PublicHeader } from '../components/public-header';
import { listAnnouncements, type Announcement } from '../lib/api';

export const Route = createFileRoute('/announcements')({
  component: PublicAnnouncements,
});

function PublicAnnouncements() {
  const [items, setItems] = useState<Announcement[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listAnnouncements()
      .then((r) => {
        if (!cancelled) setItems(r.announcements);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not load announcements.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="min-h-screen bg-slate-50">
      <PublicHeader inner="max-w-5xl" />

      <section className="relative overflow-hidden border-b border-slate-200/70 bg-white">
        <div
          aria-hidden
          className="pointer-events-none absolute -right-24 -top-28 size-[26rem] rounded-full bg-[var(--brand-sky)]/25 blur-3xl"
        />
        <div className="relative mx-auto flex w-full max-w-5xl items-center justify-between gap-6 px-4 pb-8 pt-10 sm:px-6 sm:pb-9">
          <div className="max-w-2xl">
            <p className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.16em] text-[var(--brand-deep)]">
              <Radio size={12} aria-hidden />
              Health center updates
            </p>
            <h1 className="mt-2.5 font-display text-[30px] font-semibold leading-tight tracking-[-0.02em] text-slate-900 sm:text-[34px]">
              Announcements
            </h1>
            <p className="mt-2 max-w-xl text-[14px] leading-6 text-slate-600">
              Schedule changes, vaccination days and health advisories from Barangay 11. No account needed to
              read them.
            </p>
          </div>
          <span
            aria-hidden
            className="hidden size-24 shrink-0 items-center justify-center rounded-[1.75rem] bg-[var(--brand-tint)] text-[var(--brand-deep)] ring-1 ring-inset ring-[var(--brand-deep)]/10 md:flex"
          >
            <Megaphone size={38} strokeWidth={1.5} />
          </span>
        </div>
      </section>

      <main className="mx-auto w-full max-w-5xl px-4 py-7 sm:px-6">
        {error && (
          <p
            role="alert"
            className="rounded-2xl bg-destructive/10 px-4 py-3 text-sm text-destructive"
          >
            {error}
          </p>
        )}
        {items === null && !error && <AnnouncementFeedSkeleton />}
        {items !== null && <AnnouncementFeed items={items} />}
      </main>
    </div>
  );
}
