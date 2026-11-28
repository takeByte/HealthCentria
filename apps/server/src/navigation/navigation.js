/**
 * BUSINESS LOGIC: where each account goes. The clients ask; this file decides.
 * It replaces the redirect rules and sidebar menus that used to be written into
 * the web app.
 */
import { SCREENS, canAccess } from './screens.js';

const DASHBOARDS = { patient: 'patient-dashboard', staff: 'staff-dashboard', admin: 'admin-dashboard' };

const item = (screen, label, group) => ({ screen, label, group });

const PATIENT_MENU = [
  item('patient-dashboard', 'Dashboard', 'Overview'),
  item('patient-services', 'Services', 'Care'),
  item('patient-book-appointment', 'Book Appointment', 'Care'),
  item('patient-appointments', 'My Appointments', 'Care'),
  item('patient-records', 'My Records', 'Care'),
  item('patient-activity', 'Activity', 'Care'),
  item('patient-assistant', 'AI Assistant', 'Care'),
  item('patient-announcements', 'Announcements', 'Communication'),
  item('patient-notifications', 'Notifications', 'Communication'),
  item('patient-profile', 'My Profile', 'Account'),
  item('patient-settings', 'Settings', 'Account'),
];

const CLINIC_MENU = [
  item('staff-appointments', 'Appointments', 'Clinic'),
  item('staff-patients', 'Patients', 'Clinic'),
  item('staff-walk-in', 'Walk-in', 'Clinic'),
  item('staff-services', 'Services', 'Clinic'),
  item('staff-announcements', 'Announcements', 'Communication'),
  item('staff-notifications', 'Notifications', 'Communication'),
  item('staff-assistant', 'AI Assistant', 'Communication'),
];

const STAFF_MENU = [
  item('staff-dashboard', 'Dashboard', 'Overview'),
  ...CLINIC_MENU,
  item('staff-activity', 'Activity', 'Insights'),
  item('staff-reports', 'Reports', 'Insights'),
  item('staff-profile', 'My Profile', 'Account'),
];

const ADMIN_MENU = [
  item('admin-dashboard', 'Dashboard', 'Overview'),
  ...CLINIC_MENU,
  item('admin-activity', 'Activity log', 'Insights'),
  item('staff-reports', 'Reports', 'Insights'),
  item('admin-staff-accounts', 'User Management', 'Administration'),
  item('admin-backups', 'Backups', 'Administration'),
  item('admin-settings', 'Settings', 'Administration'),
  item('staff-profile', 'My Profile', 'Account'),
];

const MENUS = { patient: PATIENT_MENU, staff: STAFF_MENU, admin: ADMIN_MENU };

/** BUSINESS LOGIC: the account's own dashboard ("home" once signed in). */
export function dashboardFor(user) {
  return DASHBOARDS[user?.role] ?? 'home';
}

/** BUSINESS LOGIC: the screen to show right after sign-in or registration. */
export function nextScreenFor(user) {
  if (user?.role === 'patient' && user.profileCompleted === false) return 'patient-profile-setup';
  return dashboardFor(user);
}

/** BUSINESS LOGIC: screens that forward to another step instead of the dashboard. */
function redirectsFor(user) {
  if (user?.role !== 'patient' || user.profileCompleted !== false) return {};
  return {
    'patient-book-appointment': 'patient-profile-setup',
    'patient-profile': 'patient-profile-setup',
  };
}

/**
 * Everything a client needs to navigate, for one account (null = signed out).
 * `user` is the public shape from utils/present-user.js.
 */
export function buildNavigation(user) {
  const screens = Object.keys(SCREENS).filter((screen) => canAccess(user, screen));
  const redirects = redirectsFor(user);
  const menu = (MENUS[user?.role] ?? []).filter(
    (entry) => canAccess(user, entry.screen) || redirects[entry.screen],
  );
  const inMenu = (screen) => (menu.some((entry) => entry.screen === screen) ? screen : null);
  const patient = user?.role === 'patient';
  return {
    role: user?.role ?? 'guest',
    permissions: user?.permissions ?? [],
    home: dashboardFor(user),
    // Where to go when a screen is not allowed.
    fallback: user ? dashboardFor(user) : 'login',
    afterSignOut: 'login',
    screens,
    redirects,
    menu,
    profile: inMenu(patient ? 'patient-profile' : 'staff-profile'),
    notifications: inMenu(patient ? 'patient-notifications' : 'staff-notifications'),
  };
}

/**
 * Screen a notification opens. New notifications store the screen name; older
 * rows in the database still hold a web path, so those are translated here.
 */
const LEGACY_NOTIFICATION_LINKS = {
  '/app/dashboard': 'patient-dashboard',
  '/app/appointments': 'patient-appointments',
  '/app/announcements': 'patient-announcements',
  '/staff/dashboard': 'staff-dashboard',
  '/staff/appointments': 'staff-appointments',
  '/staff/announcements': 'staff-announcements',
};

export function notificationScreen(stored) {
  if (SCREENS[stored]) return stored;
  return LEGACY_NOTIFICATION_LINKS[stored] ?? null;
}
