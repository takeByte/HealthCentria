import { createRootRoute, Outlet, redirect } from '@tanstack/react-router';
import { EditConflictNotice } from '../components/edit-conflict-notice';
import { FlashToast } from '../components/flash-toast';
import { destination, screenForPath, screenRedirect } from '../lib/navigation';

export const Route = createRootRoute({
  // The single route guard. BUSINESS LOGIC: the API says whether this account may
  // open the screen and, if not, where to go instead (GET /api/v1/navigation).
  beforeLoad: async ({ location }) => {
    const screen = screenForPath(location.pathname);
    if (!screen) return;
    const target = await screenRedirect(screen);
    if (target) throw redirect({ to: destination(target), replace: true });
  },
  component: RootComponent,
});

/**
 * Chrome-free root. Each area renders its own shell:
 * public pages use `PublicHeader`, dashboards use `DashboardShell`.
 */
function RootComponent() {
  return (
    <>
      <Outlet />
      {/* A refused save can happen on any screen, so the notice lives here. */}
      <EditConflictNotice />
      {/* Saves that navigate away hand their message over to this one. */}
      <FlashToast />
    </>
  );
}
