/**
 * BUSINESS LOGIC: the next steps the API offers after each request.
 *
 *   ROUTE_LINKS  links added to a successful response, per route
 *   ITEM_LINKS   actions added to each record, based on its current state
 *   errorLinks   how to recover when a request fails
 *
 * A link with a `screen` also tells a client which screen that step belongs to.
 * `next` is the step the server recommends right now.
 */
import { nextScreenFor, notificationScreen } from '../navigation/navigation.js';
import { screenLink } from '../navigation/screens.js';
import { hasPermission } from '../utils/permissions.js';
import { link } from './link.js';

const get = (path, extra) => link('GET', path, extra);
const post = (path, extra) => link('POST', path, extra);
const put = (path, extra) => link('PUT', path, extra);
const patch = (path, extra) => link('PATCH', path, extra);
const del = (path, extra) => link('DELETE', path, extra);

const home = () => get('/navigation', { title: 'Where to go next' });

/**
 * BUSINESS LOGIC: a link is only offered when the caller may use it. Every route
 * checks the same rules again; links just never advertise a refused action.
 */
const can = (req, permission) => hasPermission(req.user, permission);
const isRole = (req, ...roles) => roles.includes(req.user?.role);
const when = (condition, value) => (condition ? value : null);
const next = (screen, params, extra) => screenLink(screen, params, extra);

/* ------------------------------------------------------------ Item links --- */

const stillCancellable = (a) =>
  ['pending', 'confirmed'].includes(a.status) &&
  (!a.cancellableUntil || Date.now() < new Date(a.cancellableUntil).getTime());

/** BUSINESS LOGIC: what a patient may do with one of their appointments. */
function patientAppointment(a) {
  return {
    collection: get('/appointments/mine'),
    cancel: stillCancellable(a) ? patch(`/appointments/${a.id}/cancel`) : null,
  };
}

/** BUSINESS LOGIC: the clinic's next actions follow the appointment status. */
function clinicAppointment(a) {
  const pending = a.status === 'pending';
  const confirmed = a.status === 'confirmed';
  const completed = a.status === 'completed';
  return {
    collection: get('/appointments'),
    confirm: pending ? patch(`/appointments/${a.id}/confirm`) : null,
    decline: pending ? patch(`/appointments/${a.id}/decline`) : null,
    visit: confirmed || completed ? next('staff-visit', { id: a.id }) : null,
    complete: confirmed ? patch(`/appointments/${a.id}/complete`) : null,
    correctRecord: completed ? patch(`/appointments/${a.id}/record`) : null,
  };
}

const patientRecord = (p) => ({
  self: next('staff-patient-record', { id: p.id }),
  update: patch(`/patients/${p.id}`),
  updateMedical: patch(`/patients/${p.id}/medical`),
});

const service = (s, { req }) => ({
  validDates: get(`/services/${s.id}/valid-dates`),
  update: when(can(req, 'services.manage'), patch(`/services/${s.id}`)),
});

const announcement = (a, { req }) => ({
  collection: get('/announcements'),
  update: when(can(req, 'announcements.manage'), patch(`/announcements/${a.id}`)),
  delete: when(can(req, 'announcements.manage'), del(`/announcements/${a.id}`)),
});

const staffAccount = (a) => ({ update: patch(`/staff-accounts/${a.id}`) });

function notification(n) {
  const screen = notificationScreen(n.target);
  return {
    markRead: n.read ? null : patch(`/notifications/${n.id}/read`),
    target: screen ? next(screen) : null,
  };
}

const backupFile = (f) => {
  const name = encodeURIComponent(f.name);
  return {
    download: get(`/admin/settings/backup/download/${name}`),
    tables: get(`/admin/settings/backup/${name}/tables`),
    delete: del(`/admin/settings/backup/${name}`),
  };
};

export const ITEM_LINKS = {
  'GET /appointments': { appointments: clinicAppointment },
  'GET /appointments/mine': { appointments: patientAppointment },
  'POST /appointments': { appointment: patientAppointment },
  'PATCH /appointments/:id/cancel': { appointment: patientAppointment },
  'GET /appointments/:id/visit': { appointment: clinicAppointment },
  'POST /appointments/walk-in': { appointment: clinicAppointment },
  'PATCH /appointments/:id/confirm': { appointment: clinicAppointment },
  'PATCH /appointments/:id/decline': { appointment: clinicAppointment },
  'PATCH /appointments/:id/complete': { appointment: clinicAppointment },
  'PATCH /appointments/:id/record': { appointment: clinicAppointment },
  'GET /patients': { patients: patientRecord },
  'GET /services': { services: service },
  'POST /services': { service },
  'PATCH /services/:id': { service },
  'GET /announcements': { announcements: announcement },
  'POST /announcements': { announcement },
  'PATCH /announcements/:id': { announcement },
  'GET /staff-accounts': { accounts: staffAccount },
  'POST /staff-accounts': { account: staffAccount },
  'PATCH /staff-accounts/:id': { account: staffAccount },
  'GET /notifications': { notifications: notification },
  'PATCH /notifications/:id/read': { notification },
  'GET /admin/settings/backup': { files: backupFile },
  'PUT /admin/settings/backup': { files: backupFile },
  'POST /admin/settings/backup/run': { files: backupFile },
  'DELETE /admin/settings/backup/:name': { files: backupFile },
};

/* ----------------------------------------------------------- Route links --- */

/** After register, sign-in or Google sign-in: the server picks the next screen. */
const signedIn = ({ body }) => ({
  next: next(nextScreenFor(body.user)),
  me: get('/auth/me'),
  navigation: home(),
  logout: post('/auth/logout'),
});

const account = ({ body }) => ({
  next: next(nextScreenFor(body.user)),
  navigation: home(),
  update: patch('/auth/me'),
  changePassword: put('/auth/password'),
  logout: post('/auth/logout'),
});

const queueStep = () => ({
  next: next('staff-appointments'),
  queue: next('staff-appointments'),
  dashboard: home(),
});

const visitLocks = ({ params }) => ({
  locks: get(`/appointments/${params.id}/record/locks`),
  acquire: post(`/appointments/${params.id}/record/locks/acquire`),
  release: post(`/appointments/${params.id}/record/locks/release`),
  visit: next('staff-visit', { id: params.id }),
});

const recordLocks = ({ params }) => ({
  locks: get(`/edit-locks/${params.resource}`),
  ...(params.id
    ? {
        lock: get(`/edit-locks/${params.resource}/${params.id}`),
        acquire: post(`/edit-locks/${params.resource}/${params.id}/acquire`),
        release: post(`/edit-locks/${params.resource}/${params.id}/release`),
      }
    : {}),
});

/** The settings cards share one shape: read, save, reset and (some) test. */
function settingsCard(name, { save = 'PUT', reset = true, test = true } = {}) {
  const path = `/admin/settings/${name}`;
  const links = () => ({
    settings: get(path),
    save: link(save, path),
    ...(reset ? { reset: del(path) } : {}),
    ...(test ? { test: post(`${path}/test`) } : {}),
    allSettings: next('admin-settings'),
  });
  return Object.fromEntries(
    [
      `GET /admin/settings/${name}`,
      `${save} /admin/settings/${name}`,
      ...(reset ? [`DELETE /admin/settings/${name}`] : []),
      ...(test ? [`POST /admin/settings/${name}/test`] : []),
    ].map((key) => [key, links]),
  );
}

const drive = () => ({
  settings: get('/admin/settings/google-drive'),
  connect: post('/admin/settings/google-drive/connect'),
  disconnect: del('/admin/settings/google-drive/connection'),
  test: post('/admin/settings/google-drive/test'),
  folder: put('/admin/settings/google-drive/folder'),
  credentials: put('/admin/settings/google-drive/credentials'),
  allSettings: next('admin-settings'),
});

const backups = ({ params }) => ({
  backups: next('admin-backups'),
  settings: put('/admin/settings/backup'),
  run: post('/admin/settings/backup/run'),
  ...(params.name
    ? {
        tables: get(`/admin/settings/backup/${encodeURIComponent(params.name)}/tables`),
        download: get(`/admin/settings/backup/download/${encodeURIComponent(params.name)}`),
      }
    : {}),
});

const activity = ({ req }) => ({
  policy: get('/activity/policy'),
  mine: when(isRole(req, 'staff'), get('/activity/mine')),
  me: when(isRole(req, 'patient'), get('/activity/me')),
  log: when(isRole(req, 'admin'), next('admin-activity')),
  dashboard: home(),
});

const adminActivity = () => ({
  log: next('admin-activity'),
  summary: get('/activity/summary'),
  exportCsv: get('/activity/export'),
  exportSheets: post('/activity/export/sheets'),
  exportPdf: post('/activity/export/pdf'),
  purge: post('/activity/purge'),
});

const reports = () => ({
  overview: get('/reports/overview'),
  visitsPerService: get('/reports/visits-per-service'),
  appointmentsByStatus: get('/reports/appointments-by-status'),
  monthlyTrends: get('/reports/monthly-trends'),
  patients: get('/reports/patients'),
  exportPdf: get('/reports/export.pdf'),
  exportCsv: get('/reports/visits-per-service/export'),
  exportRecipients: get('/reports/export-recipients'),
});

const patientSelf = () => ({
  profile: next('patient-profile'),
  emailPreferences: get('/patients/email-preferences'),
  appointments: next('patient-appointments'),
  dashboard: home(),
});

const patientAdmin = ({ params }) => ({
  collection: next('staff-patients'),
  ...(params.id ? patientRecord({ id: params.id }) : {}),
});

export const ROUTE_LINKS = {
  // Entry point and navigation
  'GET /': () => ({
    health: get('/health'),
    navigation: home(),
    login: next('login'),
    register: next('register'),
    googleSignIn: get('/auth/google'),
    announcements: next('announcements'),
    services: get('/services'),
    publicSettings: get('/settings/public'),
  }),
  'GET /navigation': ({ body }) =>
    body.navigation.role === 'guest'
      ? { next: next('login'), login: next('login'), register: next('register') }
      : { next: next(body.navigation.home), me: get('/auth/me'), logout: post('/auth/logout') },
  'GET /health': () => ({ navigation: home() }),

  // Authentication
  'POST /auth/register': (ctx) => ({
    ...signedIn(ctx),
    verifyEmail: post('/auth/email/verify/confirm'),
    resendVerification: post('/auth/email/verify/request'),
  }),
  'POST /auth/login': signedIn,
  'POST /auth/google/callback': signedIn,
  'POST /auth/logout': () => ({ next: next('login'), login: next('login'), register: next('register'), home: next('home') }),
  'GET /auth/me': account,
  'PATCH /auth/me': account,
  'PUT /auth/password': () => ({ next: home(), me: get('/auth/me') }),
  'POST /auth/change-password': () => ({ next: home(), me: get('/auth/me') }),
  'POST /auth/password/forgot': () => ({ next: post('/auth/password/reset'), login: next('login') }),
  'POST /auth/password/reset': () => ({ next: next('login'), login: next('login') }),
  'POST /auth/email/verify/request': () => ({ next: post('/auth/email/verify/confirm'), me: get('/auth/me') }),
  'POST /auth/email/verify/confirm': () => ({ next: home(), me: get('/auth/me') }),
  'GET /auth/google/config': () => ({ googleSignIn: get('/auth/google'), login: next('login') }),
  'GET /auth/google': () => ({ callback: post('/auth/google/callback'), login: next('login') }),

  // Appointments
  'POST /appointments': () => ({
    next: next('patient-appointments'),
    appointments: next('patient-appointments'),
    dashboard: next('patient-dashboard'),
  }),
  'GET /appointments/mine': () => ({ book: next('patient-book-appointment'), services: next('patient-services'), dashboard: home() }),
  'PATCH /appointments/:id/cancel': () => ({
    next: next('patient-appointments'),
    book: next('patient-book-appointment'),
    dashboard: home(),
  }),
  'GET /appointments': ({ req }) => ({
    walkIn: when(can(req, 'walkin.manage'), next('staff-walk-in')),
    calendar: get('/appointments/calendar-link'),
    dashboard: home(),
  }),
  'GET /appointments/:id/visit': ({ params }) => ({ queue: next('staff-appointments'), ...visitLocks({ params }) }),
  'GET /appointments/calendar-link': queueStep,
  'GET /appointments/lookup-patient': ({ req }) => ({
    walkIn: when(can(req, 'walkin.manage'), next('staff-walk-in')),
    queue: when(can(req, 'appointments.manage'), next('staff-appointments')),
  }),
  'POST /appointments/walk-in': queueStep,
  'PATCH /appointments/:id/confirm': queueStep,
  'PATCH /appointments/:id/decline': queueStep,
  'PATCH /appointments/:id/complete': queueStep,
  'PATCH /appointments/:id/record': queueStep,
  'GET /appointments/:id/record/locks': visitLocks,
  'POST /appointments/:id/record/locks/acquire': visitLocks,
  'POST /appointments/:id/record/locks/release': visitLocks,

  // Patients
  'GET /patients/profile': patientSelf,
  'PUT /patients/profile': ({ body }) => ({
    next: next(nextScreenFor(body.user)),
    book: next('patient-book-appointment'),
    ...patientSelf(),
  }),
  'GET /patients/email-preferences': patientSelf,
  'PUT /patients/email-preferences': patientSelf,
  'GET /patients': ({ req }) => ({ walkIn: when(can(req, 'walkin.manage'), next('staff-walk-in')), dashboard: home() }),
  'GET /patients/:id': patientAdmin,
  'PATCH /patients/:id': patientAdmin,
  'PATCH /patients/:id/medical': patientAdmin,
  'POST /patients/:id/delete': () => ({ next: next('staff-patients'), collection: next('staff-patients') }),

  // Services
  'GET /services': ({ req }) => ({
    create: when(can(req, 'services.manage'), post('/services')),
    book: when(isRole(req, 'patient'), next('patient-book-appointment')),
    login: when(!req.user, next('login')),
  }),
  'GET /services/:id/valid-dates': ({ params }) => ({
    book: post('/appointments', { screen: 'patient-book-appointment', params: { service: params.id } }),
    services: get('/services'),
  }),
  'POST /services': () => ({ collection: get('/services') }),
  'PATCH /services/:id': () => ({ collection: get('/services') }),

  // Announcements
  'GET /announcements': ({ req }) => ({
    create: when(can(req, 'announcements.manage'), post('/announcements')),
    login: when(!req.user, next('login')),
  }),
  'POST /announcements': () => ({ collection: get('/announcements') }),
  'PATCH /announcements/:id': () => ({ collection: get('/announcements') }),
  'DELETE /announcements/:id': () => ({ next: get('/announcements'), collection: get('/announcements') }),
  'GET /sync/announcements/:id': ({ params }) => ({
    update: patch(`/announcements/${params.id}`),
    collection: get('/announcements'),
  }),

  // Record edit locks
  'GET /edit-locks/:resource': recordLocks,
  'GET /edit-locks/:resource/:id': recordLocks,
  'POST /edit-locks/:resource/:id/acquire': recordLocks,
  'POST /edit-locks/:resource/:id/release': recordLocks,

  // Notifications
  'GET /notifications': () => ({ markAllRead: post('/notifications/read-all'), dashboard: home() }),
  'PATCH /notifications/:id/read': () => ({ collection: get('/notifications') }),
  'POST /notifications/read-all': () => ({ collection: get('/notifications') }),

  // Staff accounts
  'GET /staff-accounts': () => ({ create: post('/staff-accounts'), dashboard: home() }),
  'POST /staff-accounts': () => ({ collection: get('/staff-accounts') }),
  'PATCH /staff-accounts/:id': () => ({ collection: get('/staff-accounts') }),

  // Reports
  'GET /reports/overview': reports,
  'GET /reports/visits-per-service': reports,
  'GET /reports/appointments-by-status': reports,
  'GET /reports/monthly-trends': reports,
  'GET /reports/patients': reports,
  'GET /reports/export-recipients': reports,
  'POST /reports/visits-per-service/sheets': reports,
  // The three below answer with a file; JSON (and these links) only on failure.
  'GET /reports/export.pdf': reports,
  'GET /reports/visits-per-service/export': reports,
  'POST /reports/visits-per-service/pdf': reports,

  // Activity log
  'GET /activity': adminActivity,
  'GET /activity/summary': adminActivity,
  'GET /activity/export': adminActivity,
  'POST /activity/export/sheets': adminActivity,
  'POST /activity/export/pdf': adminActivity,
  'POST /activity/purge': adminActivity,
  'GET /activity/policy': activity,
  'GET /activity/mine': activity,
  'GET /activity/me': activity,

  // Assistant
  'GET /assistant/status': () => ({ chat: post('/assistant/chat'), dashboard: home() }),
  'POST /assistant/chat': () => ({ status: get('/assistant/status'), chat: post('/assistant/chat') }),

  // System settings
  'GET /settings/public': () => ({ login: next('login'), register: next('register') }),
  'GET /settings': () => ({ update: patch('/settings'), dashboard: home() }),
  'PATCH /settings': () => ({ settings: get('/settings') }),

  // Superadmin approvals
  'GET /approvals/status/:id': ({ params }) => ({
    status: get(`/approvals/status/${params.id}`),
    cancel: del(`/approvals/status/${params.id}`),
  }),
  'DELETE /approvals/status/:id': () => ({ settings: next('admin-settings') }),
  'GET /approvals/:token': ({ params }) => ({
    confirm: post(`/approvals/${params.token}/confirm`),
    deny: post(`/approvals/${params.token}/deny`),
  }),
  'POST /approvals/:token/confirm': () => ({ next: next('home') }),
  'POST /approvals/:token/deny': () => ({ next: next('home') }),

  // Integration settings (admin)
  ...settingsCard('google'),
  ...settingsCard('recaptcha', { test: false }),
  ...settingsCard('ai'),
  ...settingsCard('uploadthing', { test: false }),
  ...settingsCard('email'),
  ...settingsCard('google-sheets'),
  ...settingsCard('google-calendar', { save: 'PATCH', reset: false }),
  'POST /admin/settings/google-calendar/sync': () => ({
    settings: get('/admin/settings/google-calendar'),
    allSettings: next('admin-settings'),
  }),
  'GET /admin/settings/google-drive': drive,
  'POST /admin/settings/google-drive/connect': () => ({
    callback: post('/admin/settings/google-drive/callback'),
    settings: get('/admin/settings/google-drive'),
  }),
  'POST /admin/settings/google-drive/callback': () => ({
    next: next('admin-settings', {}, { anchor: 'google-drive' }),
    ...drive(),
  }),
  'DELETE /admin/settings/google-drive/connection': drive,
  'POST /admin/settings/google-drive/test': drive,
  'POST /admin/settings/google-drive/credentials/test': drive,
  'PUT /admin/settings/google-drive/folder': drive,
  'DELETE /admin/settings/google-drive/folder': drive,
  'PUT /admin/settings/google-drive/credentials': drive,
  'DELETE /admin/settings/google-drive/credentials': drive,

  // Backups
  'GET /admin/settings/backup': backups,
  'PUT /admin/settings/backup': backups,
  'POST /admin/settings/backup/run': backups,
  'GET /admin/settings/backup/download/:name': backups,
  'GET /admin/settings/backup/:name/tables': backups,
  'POST /admin/settings/backup/:name/export/csv': backups,
  'POST /admin/settings/backup/:name/export/sheets': backups,
  'POST /admin/settings/backup/:name/export/pdf': backups,
  'DELETE /admin/settings/backup/:name': backups,
};

/* ----------------------------------------------------------- Error links --- */

/** Extra ways forward for specific failed routes. */
const ROUTE_ERROR_LINKS = {
  'POST /auth/login': () => ({
    retry: post('/auth/login'),
    forgotPassword: next('forgot-password'),
    register: next('register'),
  }),
  'POST /auth/register': () => ({ retry: post('/auth/register'), login: next('login') }),
  'POST /auth/password/forgot': () => ({ retry: post('/auth/password/forgot'), login: next('login') }),
  'POST /auth/password/reset': () => ({ retry: post('/auth/password/reset'), requestCode: next('forgot-password') }),
  'GET /auth/google': () => ({ next: next('login'), login: next('login') }),
  'POST /auth/google/callback': () => ({ next: next('login'), retry: get('/auth/google') }),
  'POST /admin/settings/google-drive/callback': () => ({
    next: next('admin-settings', {}, { anchor: 'google-drive' }),
    retry: post('/admin/settings/google-drive/connect'),
  }),
  'POST /appointments': () => ({ appointments: next('patient-appointments'), services: next('patient-services') }),
  'PATCH /appointments/:id/cancel': () => ({ appointments: next('patient-appointments') }),
  'PATCH /appointments/:id/confirm': queueStep,
  'PATCH /appointments/:id/decline': queueStep,
  'PATCH /appointments/:id/complete': queueStep,
  'PATCH /appointments/:id/record': queueStep,
};

/** The GET that returns the latest copy after a refused edit: the record, else its list. */
function reloadLink(req, key) {
  if (!key || !['PATCH', 'PUT', 'DELETE'].includes(req.method)) return null;
  const template = key.split(' ')[1].replace(/\/(confirm|decline|complete|cancel|medical|record)$/, '');
  for (const candidate of [template, template.replace(/\/:\w+$/, '')]) {
    if (ROUTE_LINKS[`GET ${candidate}`]) {
      return get(candidate.replace(/:(\w+)/g, (_, name) => encodeURIComponent(req.params?.[name] ?? '')));
    }
  }
  return null;
}

/** BUSINESS LOGIC: recovery steps by status code. */
export function errorLinks({ req, res, body, key }) {
  const links = { ...(key ? ROUTE_ERROR_LINKS[key]?.({ req, body, params: req.params ?? {} }) : {}) };
  const status = res.statusCode;
  const path = req.originalUrl;
  const signingIn = key === 'POST /auth/login';
  if (status === 401 && !signingIn) Object.assign(links, { next: next('login'), login: next('login') });
  if (status === 403) links.navigation = home();
  if (body.code === 'PROFILE_INCOMPLETE') links.next = next('patient-profile-setup');
  // A refused edit — stale copy (409) or held by someone else (423) — on a route
  // with no recovery steps of its own: read the latest copy again.
  if ((status === 409 || status === 423) && Object.keys(links).length === 0) {
    const reload = reloadLink(req, key);
    if (reload) links.reload = reload;
  }
  if (body.approvalId) {
    links.approvalStatus = get(`/approvals/status/${body.approvalId}`);
    links.cancelApproval = del(`/approvals/status/${body.approvalId}`);
    links.retry = { href: path, method: req.method, headers: ['X-Super-Pin', 'X-Approval-Id'] };
  }
  if (status === 429) links.retry = { href: path, method: req.method };
  if (status >= 500) Object.assign(links, { retry: { href: path, method: req.method }, health: get('/health') });
  return links;
}

/* --------------------------------------------------------------- Builder --- */

const withoutEmpty = (links) => Object.fromEntries(Object.entries(links).filter(([, value]) => value));

function decorate(value, build, context) {
  const one = (item) =>
    item && typeof item === 'object' ? { ...item, _links: withoutEmpty(build(item, context)) } : item;
  return Array.isArray(value) ? value.map(one) : one(value);
}

/** The response body with `_links` added. */
export function buildLinks({ req, res, body, key }) {
  const ok = res.statusCode < 400;
  const context = { req, res, body, key, params: req.params ?? {} };
  const result = { ...body };

  if (ok && key) {
    for (const [property, build] of Object.entries(ITEM_LINKS[key] ?? {})) {
      if (result[property]) result[property] = decorate(result[property], build, context);
    }
  }

  result._links = withoutEmpty({
    self: { href: req.originalUrl, method: req.method },
    ...(ok ? (key ? ROUTE_LINKS[key]?.(context) : {}) : errorLinks(context)),
    root: get('/'),
    ...body._links,
  });
  return result;
}
