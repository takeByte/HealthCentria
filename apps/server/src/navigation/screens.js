/**
 * BUSINESS LOGIC: the screen catalog — which screens exist and who may open each.
 *
 * The API refers to screens by name only, never by a web URL, so a web, mobile
 * or desktop client can map the same name to its own view.
 *
 *   roles       who may open it (omitted = everyone, signed in or not)
 *   permission  extra staff capability required (admins always pass)
 *   when        extra condition on the signed-in account
 *   api         the endpoint that backs the screen (used to build its link)
 */
import { link } from '../hypermedia/link.js';
import { hasPermission } from '../utils/permissions.js';

const PATIENT = ['patient'];
const OPS = ['staff', 'admin'];
const ADMIN = ['admin'];

const profileDone = (user) => user.profileCompleted !== false;
const profileMissing = (user) => user.profileCompleted === false;

export const SCREENS = {
  // Public
  home: { api: ['GET', '/'] },
  announcements: { api: ['GET', '/announcements'] },
  login: { api: ['POST', '/auth/login'] },
  register: { api: ['POST', '/auth/register'] },
  'forgot-password': { api: ['POST', '/auth/password/forgot'] },
  'google-sign-in-return': { api: ['POST', '/auth/google/callback'] },
  'approve-change': { api: ['GET', '/approvals/{token}'] },

  // Patient
  'patient-dashboard': { roles: PATIENT, api: ['GET', '/appointments/mine'] },
  'patient-profile-setup': { roles: PATIENT, when: profileMissing, api: ['PUT', '/patients/profile'] },
  'patient-profile': { roles: PATIENT, when: profileDone, api: ['GET', '/patients/profile'] },
  'patient-book-appointment': { roles: PATIENT, when: profileDone, api: ['POST', '/appointments'] },
  'patient-appointments': { roles: PATIENT, api: ['GET', '/appointments/mine'] },
  'patient-services': { roles: PATIENT, api: ['GET', '/services'] },
  'patient-records': { roles: PATIENT, api: ['GET', '/patients/profile'] },
  'patient-activity': { roles: PATIENT, api: ['GET', '/activity/me'] },
  'patient-assistant': { roles: PATIENT, api: ['GET', '/assistant/status'] },
  'patient-announcements': { roles: PATIENT, api: ['GET', '/announcements'] },
  'patient-notifications': { roles: PATIENT, api: ['GET', '/notifications'] },
  'patient-settings': { roles: PATIENT, api: ['GET', '/patients/email-preferences'] },

  // Staff (admins share these screens)
  // Every staff member has a dashboard; its figures come from endpoints their permissions open.
  'staff-dashboard': { roles: OPS, api: ['GET', '/auth/me'] },
  'staff-appointments': { roles: OPS, permission: 'appointments.manage', api: ['GET', '/appointments'] },
  'staff-visit': { roles: OPS, permission: 'appointments.manage', api: ['GET', '/appointments/{id}/visit'] },
  'staff-patients': { roles: OPS, permission: 'patients.manage', api: ['GET', '/patients'] },
  'staff-patient-record': { roles: OPS, permission: 'patients.manage', api: ['GET', '/patients/{id}'] },
  'staff-walk-in': { roles: OPS, permission: 'walkin.manage', api: ['POST', '/appointments/walk-in'] },
  'staff-services': { roles: OPS, permission: 'services.manage', api: ['GET', '/services'] },
  'staff-announcements': { roles: OPS, permission: 'announcements.manage', api: ['GET', '/announcements'] },
  'staff-reports': { roles: OPS, permission: 'reports.view', api: ['GET', '/reports/overview'] },
  'staff-notifications': { roles: OPS, api: ['GET', '/notifications'] },
  'staff-assistant': { roles: OPS, api: ['GET', '/assistant/status'] },
  'staff-activity': { roles: ['staff'], api: ['GET', '/activity/mine'] },
  'staff-profile': { roles: OPS, api: ['GET', '/auth/me'] },

  // Admin only
  'admin-dashboard': { roles: ADMIN, api: ['GET', '/reports/overview'] },
  'admin-activity': { roles: ADMIN, api: ['GET', '/activity'] },
  'admin-staff-accounts': { roles: ADMIN, api: ['GET', '/staff-accounts'] },
  'admin-backups': { roles: ADMIN, api: ['GET', '/admin/settings/backup'] },
  'admin-settings': { roles: ADMIN, api: ['GET', '/settings'] },
  'drive-connect-return': { roles: ADMIN, api: ['POST', '/admin/settings/google-drive/callback'] },
};

/** BUSINESS LOGIC: may this account (null = signed out) open this screen? */
export function canAccess(user, screen) {
  const rule = SCREENS[screen];
  if (!rule) return false;
  if (!rule.roles) return true;
  if (!user || !rule.roles.includes(user.role)) return false;
  if (rule.permission && !hasPermission(user, rule.permission)) return false;
  return rule.when ? rule.when(user) : true;
}

/** The link for a screen: how to call its endpoint, plus the screen name. */
export function screenLink(screen, params = {}, extra = {}) {
  const [method, template] = SCREENS[screen].api;
  const path = template.replace(/\{(\w+)\}/g, (match, key) => params[key] ?? match);
  return link(method, path, {
    screen,
    ...(Object.keys(params).length ? { params } : {}),
    ...extra,
  });
}
