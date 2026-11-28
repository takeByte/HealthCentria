/**
 * Server-driven navigation, web side.
 *
 * BUSINESS LOGIC lives in the API (apps/server/src/navigation/): which screens an
 * account may open, where it goes otherwise, what comes next after an action and
 * what the menu contains. This file only
 *   1. translates the API's screen names into this app's pages, and
 *   2. asks the API and follows its answer.
 * A mobile or desktop client does the same with its own views.
 */
import { clearSession, getSession, setSession, sessionFieldsFrom, type ApiUser } from './auth';
import { API_BASE } from './config';

/** The only page addresses in the web app: one line per screen name. */
export const SCREEN_PATHS = {
  home: '/',
  announcements: '/announcements',
  login: '/login',
  register: '/register',
  'forgot-password': '/forgot-password',
  'google-sign-in-return': '/auth/callback',
  'approve-change': '/approve/$token',
  'patient-dashboard': '/app/dashboard',
  'patient-profile-setup': '/app/profile/complete',
  'patient-profile': '/app/profile',
  'patient-book-appointment': '/app/appointments/new',
  'patient-appointments': '/app/appointments',
  'patient-services': '/app/services',
  'patient-records': '/app/records',
  'patient-activity': '/app/activity',
  'patient-assistant': '/app/assistant',
  'patient-announcements': '/app/announcements',
  'patient-notifications': '/app/notifications',
  'patient-settings': '/app/settings',
  'staff-dashboard': '/staff/dashboard',
  'staff-appointments': '/staff/appointments',
  'staff-visit': '/staff/visits/$appointmentId',
  'staff-patients': '/staff/patients',
  'staff-patient-record': '/staff/patients/$patientId',
  'staff-walk-in': '/staff/walk-in',
  'staff-services': '/staff/services',
  'staff-announcements': '/staff/announcements',
  'staff-reports': '/staff/reports',
  'staff-notifications': '/staff/notifications',
  'staff-assistant': '/staff/assistant',
  'staff-activity': '/staff/activity',
  'staff-profile': '/staff/profile',
  'admin-dashboard': '/admin/dashboard',
  'admin-activity': '/admin/activity',
  'admin-staff-accounts': '/admin/staff-accounts',
  'admin-backups': '/admin/backups',
  'admin-settings': '/admin/settings',
  'drive-connect-return': '/admin/google-drive/callback',
} as const;

export type ScreenName = keyof typeof SCREEN_PATHS;

/** One HATEOAS link from an API response. */
export interface ApiLink {
  href: string;
  method: string;
  /** Screen this step belongs to. */
  screen?: string;
  params?: Record<string, string>;
  anchor?: string;
  /** Leaves the API (Google's consent page). */
  external?: boolean;
}

export type ApiLinks = Record<string, ApiLink | undefined>;

export interface MenuEntry {
  screen: string;
  label: string;
  group: string;
}

/** What GET /api/v1/navigation (and sign-in) returns. */
export interface Navigation {
  role: string;
  permissions: string[];
  home: string;
  fallback: string;
  afterSignOut: string;
  screens: string[];
  redirects: Record<string, string>;
  menu: MenuEntry[];
  profile: string | null;
  notifications: string | null;
}

export function isScreen(name: unknown): name is ScreenName {
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(SCREEN_PATHS, name);
}

/** This app's page for a screen. Keeps the literal type so links stay checked. */
export function screenPath<S extends ScreenName>(screen: S): (typeof SCREEN_PATHS)[S] {
  return SCREEN_PATHS[screen];
}

/**
 * Page for a screen name that came from the API (screens without URL
 * parameters). `otherwise` is used only if the API named none this app knows.
 * Typed as one concrete page so the router accepts a name chosen at run time.
 */
export function destination(screen: string | null | undefined, otherwise: ScreenName = 'home'): '/' {
  return SCREEN_PATHS[isScreen(screen) ? screen : otherwise] as '/';
}

/** The screen name for the address being opened, or null for an unknown page. */
export function screenForPath(pathname: string): ScreenName | null {
  const parts = pathname.split('/').filter(Boolean);
  const entries = Object.entries(SCREEN_PATHS) as Array<[ScreenName, string]>;
  const matches = (pattern: string, exact: boolean) => {
    const wanted = pattern.split('/').filter(Boolean);
    return (
      wanted.length === parts.length &&
      wanted.every((part, i) => part === parts[i] || (!exact && part.startsWith('$')))
    );
  };
  return (
    entries.find(([, pattern]) => matches(pattern, true))?.[0] ??
    entries.find(([, pattern]) => matches(pattern, false))?.[0] ??
    null
  );
}

/* ------------------------------------------------- Asking the API --- */

const FRESH_MS = 30_000;
let cache: { token: string; at: number; navigation: Navigation } | null = null;

/** Store the navigation that arrived with a sign-in or profile response. */
export function rememberNavigation(navigation: Navigation): void {
  cache = { token: getSession()?.token ?? '', at: Date.now(), navigation };
}

/** Make the next screen change ask the API again. */
export function forgetNavigation(): void {
  cache = null;
}

/**
 * The server's current answer for this account, re-read at most every 30 s so a
 * permission change by an admin takes effect without signing in again.
 */
export async function loadNavigation(): Promise<Navigation | null> {
  let session = getSession();
  // A session without a token was never issued by the API.
  if (session && !session.token) {
    clearSession();
    session = null;
  }
  const token = session?.token ?? '';
  if (cache && cache.token === token && Date.now() - cache.at < FRESH_MS) return cache.navigation;

  try {
    const res = await fetch(`${API_BASE}/navigation`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) throw new Error(`Navigation request failed (${res.status}).`);
    const data = (await res.json()) as { sessionValid: boolean; user?: ApiUser; navigation: Navigation };
    const current = getSession();
    if (token && !data.sessionValid) {
      // Expired, revoked or deactivated: the API now treats us as signed out.
      clearSession();
    } else if (current && data.user) {
      setSession({ ...current, ...sessionFieldsFrom(data.user), navigation: data.navigation });
    }
    rememberNavigation(data.navigation);
    return data.navigation;
  } catch {
    // API unreachable: keep following its last answer for this account.
    if (session?.navigation) return session.navigation;
    return cache && cache.token === token ? cache.navigation : null;
  }
}

/** Where the API sends this account instead of `screen`; null when it may open it. */
export async function screenRedirect(screen: ScreenName): Promise<ScreenName | null> {
  const navigation = await loadNavigation();
  // Nothing to go on (API never reached): show the page, whose own requests
  // report the problem. The API still protects every piece of data.
  if (!navigation || navigation.screens.includes(screen)) return null;
  const target = navigation.redirects[screen] ?? navigation.fallback;
  return isScreen(target) && target !== screen ? target : null;
}
