import { getSession, type ApiUser } from './auth';
import { API_BASE } from './config';
import type { ApiLink, ApiLinks, Navigation } from './navigation';
import { reportEditConflict } from './edit-conflict';
import { currentSocketId } from './realtime';

export interface HealthResponse {
  success: boolean;
  message: string;
  uptime: number;
  db: string;
  timestamp: string;
}

export interface ServiceSchedule {
  mode: 'weekly' | 'nth-weekday' | 'as-needed';
  weekdays: number[];
  nthWeek?: number;
  weekday?: number;
}

export interface Service {
  id: string;
  /** Record version: send it back when editing so changes cannot overwrite each other. */
  version: number;
  name: string;
  description: string;
  schedule: ServiceSchedule;
  scheduleText: string;
  active: boolean;
  createdAt?: string;
  updatedAt?: string;
  updatedByName?: string;
}

export interface Appointment {
  id: string;
  version: number;
  service: { id: string; name: string } | string;
  day: string;
  timePreference: 'morning' | 'afternoon' | 'any';
  notes: string;
  status: 'pending' | 'confirmed' | 'declined' | 'completed' | 'cancelled';
  declineReason: string;
  diagnosis: string;
  prescription: string;
  visitNotes: string;
  /** ISO time after which the patient can no longer cancel online. */
  cancellableUntil?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface StaffAppointment extends Appointment {
  patient: { id: string; name: string; email: string } | string;
  updatedByName?: string;
  /** Set while a visit screen holds the sections: who is editing it. */
  editing?: {
    heldBy: string;
    /** True when the holder is this account (but another tab). */
    mine: boolean;
    sections: VisitLockSection[];
    /** When the last held section's lease runs out (ISO timestamp). */
    expiresAt?: string;
  } | null;
}

export class ApiError extends Error {
  status: number;
  errors?: Record<string, string[]>;
  code?: string;
  /** Extra fields from the error body (e.g. approvalId on APPROVAL_REQUIRED). */
  data?: Record<string, unknown>;
  constructor(
    status: number,
    message: string,
    errors?: Record<string, string[]>,
    code?: string,
    data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.errors = errors;
    this.code = code;
    this.data = data;
  }
}

/**
 * The record moved on since this screen loaded it, so the save was refused
 * (409 EDIT_CONFLICT or VERSION_CONFLICT). Retrying the same body cannot work:
 * the draft was written against an older copy, so reload first.
 */
export class EditConflictError extends ApiError {
  /** Version now stored on the server, when the response carried it. */
  currentVersion?: number;
  updatedAt?: string | null;
  /** The latest copy of the record, when the server sent it (announcements do). */
  current?: unknown;

  constructor(status: number, message: string, code: string, data?: Record<string, unknown>) {
    super(status, message, undefined, code, data);
    this.name = 'EditConflictError';
    this.currentVersion = typeof data?.currentVersion === 'number' ? data.currentVersion : undefined;
    this.updatedAt = typeof data?.updatedAt === 'string' ? data.updatedAt : null;
    this.current = data?.current;
  }
}

export function isEditConflict(error: unknown): error is EditConflictError {
  return error instanceof EditConflictError;
}

/**
 * A clinical section is held by another editor (423 FIELD_LOCKED). Retrying the
 * same save cannot work while that claim is live: wait for the holder to save,
 * cancel, or let the lease expire.
 */
export class FieldLockedError extends ApiError {
  /** The locked sections, e.g. ['diagnosis']. */
  sections: string[];
  /** Name of the person currently editing, when the server sent it. */
  heldBy?: string;

  constructor(status: number, message: string, data?: Record<string, unknown>) {
    super(status, message, undefined, 'FIELD_LOCKED', data);
    this.name = 'FieldLockedError';
    this.sections = Array.isArray(data?.sections) ? (data.sections as string[]) : [];
    this.heldBy = typeof data?.heldBy === 'string' ? data.heldBy : undefined;
  }
}

export function isFieldLocked(error: unknown): error is FieldLockedError {
  return error instanceof FieldLockedError;
}

/**
 * The whole record is held by another editor (423 RECORD_LOCKED), e.g. a
 * colleague has the announcement or service form open. Waiting is the only
 * useful move: retrying cannot succeed while that claim is live.
 */
export class RecordLockedError extends ApiError {
  /** Name of the person currently editing, when the server sent it. */
  heldBy?: string;
  /** When the claim's lease runs out (ISO timestamp). */
  expiresAt?: string;

  constructor(status: number, message: string, data?: Record<string, unknown>) {
    super(status, message, undefined, 'RECORD_LOCKED', data);
    this.name = 'RecordLockedError';
    this.heldBy = typeof data?.heldBy === 'string' ? data.heldBy : undefined;
    this.expiresAt = typeof data?.expiresAt === 'string' ? data.expiresAt : undefined;
  }
}

export function isRecordLocked(error: unknown): error is RecordLockedError {
  return error instanceof RecordLockedError;
}

const EDIT_CONFLICT_CODES = new Set(['EDIT_CONFLICT', 'VERSION_CONFLICT']);
const CONFLICT_FALLBACK =
  'This record was changed by someone else. Reload to see the latest version, then make your change again.';


/**
 * Email confirmation the superadmin already granted for the change being
 * replayed. Set only for the duration of that one request (see super-pin.tsx),
 * so every existing `pin => api(…, pin)` caller works unchanged.
 */
let activeApprovalId: string | null = null;

export function withApprovalId<T>(approvalId: string, run: () => Promise<T>): Promise<T> {
  activeApprovalId = approvalId;
  return run().finally(() => {
    activeApprovalId = null;
  });
}

/** Superadmin PIN header for integration changes. Sent per request, never stored. */
function pinHeader(pin: string): Record<string, string> {
  return {
    'X-Super-Pin': pin,
    ...(activeApprovalId ? { 'X-Approval-Id': activeApprovalId } : {}),
  };
}

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch(`${API_BASE}/health`);
  if (!res.ok) throw new Error(`API responded with ${res.status}`);
  return res.json() as Promise<HealthResponse>;
}

/**
 * Idempotency-Key for "create" requests. A double-click or a quick retry
 * sends the same request twice within a moment; they share one key so the server
 * creates the record once. A later, deliberate repeat gets a fresh key.
 */
const RECENT_KEY_MS = 15_000;
const recentKeys = new Map<string, { key: string; at: number }>();

function makeKey(): string {
  try {
    return crypto.randomUUID();
  } catch {
    // Non-secure contexts have no randomUUID; this is still unique enough for a 15 second window.
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  }
}

function idempotencyHeaders(path: string, body: unknown): Record<string, string> {
  const now = Date.now();
  for (const [sig, entry] of recentKeys) if (now - entry.at > RECENT_KEY_MS) recentKeys.delete(sig);
  const signature = `${path}|${JSON.stringify(body)}`;
  let entry = recentKeys.get(signature);
  if (!entry) {
    entry = { key: makeKey(), at: now };
    recentKeys.set(signature, entry);
  }
  return { 'Idempotency-Key': entry.key };
}

/** A cold API answers 503 before running any handler, so one retry is safe. */
const DB_UNAVAILABLE_RETRY_MS = 1500;

async function apiFetch<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    /** The caller syncs to the latest data itself, so skip the global "Reload latest" notice. */
    handleConflict?: boolean;
  } = {},
): Promise<T> {
  const token = getSession()?.token;
  const send = () =>
    fetch(`${API_BASE}${path}`, {
      method: options.method ?? 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        // Lets the server skip echoing this change back to this very tab.
        ...(currentSocketId() ? { 'X-Socket-Id': currentSocketId() } : {}),
        ...options.headers,
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });

  let res = await send();
  // The DB connects in the background on boot; a request that lands in that
  // window gets 503 without doing any work. Retry once before surfacing it.
  if (res.status === 503) {
    await new Promise((resolve) => setTimeout(resolve, DB_UNAVAILABLE_RETRY_MS));
    res = await send();
  }
  type ResponseBody = { message?: string; errors?: Record<string, string[]>; code?: string } & Record<string, unknown>;
  let data: ResponseBody | null = null;
  try {
    data = (await res.json()) as ResponseBody;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message = data?.message ?? `Request failed (${res.status}).`;
    const code = data?.code;
    if (res.status === 423 && code === 'FIELD_LOCKED') {
      throw new FieldLockedError(res.status, message, data ?? undefined);
    }
    if (res.status === 423 && code === 'RECORD_LOCKED') {
      throw new RecordLockedError(res.status, message, data ?? undefined);
    }
    if (res.status === 409 && code && EDIT_CONFLICT_CODES.has(code)) {
      const conflict = new EditConflictError(res.status, data?.message ?? CONFLICT_FALLBACK, code, data ?? undefined);
      if (!options.handleConflict) {
        reportEditConflict({ message: conflict.message, currentVersion: conflict.currentVersion });
      }
      throw conflict;
    }
    throw new ApiError(res.status, message, data?.errors, code, data ?? undefined);
  }
  return data as T;
}

// ---------------------------------------------------------------------------
// Superadmin email confirmation (second layer after the PIN)
// ---------------------------------------------------------------------------

export type ApprovalState = 'pending' | 'approved' | 'denied' | 'expired' | 'used' | 'cancelled';

/** The requesting admin polls this while waiting for the superadmin's click. */
export function getApprovalStatus(approvalId: string): Promise<{ status: ApprovalState; expiresAt: number }> {
  return apiFetch(`/approvals/status/${encodeURIComponent(approvalId)}`);
}

/** Closing the waiting dialog withdraws the request so the emailed link stops working. */
export function cancelApprovalRequest(approvalId: string): Promise<{ success: boolean }> {
  return apiFetch(`/approvals/status/${encodeURIComponent(approvalId)}`, { method: 'DELETE' });
}

export interface ApprovalInfo {
  status: ApprovalState;
  label: string;
  requestedBy: string;
  requestedAt: number;
  expiresAt: number;
  ip: string;
}

/** Public: what the superadmin sees after opening the emailed link. */
export function getApprovalInfo(token: string): Promise<{ approval: ApprovalInfo }> {
  return apiFetch(`/approvals/${encodeURIComponent(token)}`);
}

/** Public: the superadmin's decision. */
export function decideApproval(token: string, decision: 'confirm' | 'deny'): Promise<{ status: ApprovalState }> {
  return apiFetch(`/approvals/${encodeURIComponent(token)}/${decision}`, { method: 'POST' });
}

export function listServices(): Promise<{ services: Service[] }> {
  return apiFetch('/services');
}

export interface ServiceInput {
  name: string;
  description?: string;
  schedule: ServiceSchedule;
  active?: boolean;
}

export function createService(input: ServiceInput): Promise<{ service: Service }> {
  return apiFetch('/services', { method: 'POST', body: input });
}

export function updateService(
  id: string,
  input: Partial<ServiceInput>,
  version: number,
  owner?: string,
): Promise<{ service: Service }> {
  return apiFetch(`/services/${id}`, {
    method: 'PATCH',
    body: { ...input, version },
    headers: owner ? { 'X-Edit-Owner': owner } : {},
  });
}

export function validDates(serviceId: string, days = 30): Promise<{ dates: string[] }> {
  return apiFetch(`/services/${serviceId}/valid-dates?days=${days}`);
}

export function bookAppointment(input: {
  serviceId: string;
  day: string;
  timePreference?: string;
  notes?: string;
}): Promise<{ appointment: Appointment; _links: ApiLinks }> {
  return apiFetch('/appointments', {
    method: 'POST',
    body: input,
    headers: idempotencyHeaders('/appointments', input),
  });
}

export function myAppointments(): Promise<{ appointments: Appointment[] }> {
  return apiFetch('/appointments/mine');
}

export function cancelAppointment(id: string): Promise<{ appointment: Appointment }> {
  return apiFetch(`/appointments/${id}/cancel`, { method: 'PATCH' });
}

export interface PatientProfileInput {
  fullName: string;
  birthdate: string;
  address: string;
  barangay: string;
  contactNumber: string;
  householdNumber?: string;
  emergencyName?: string;
  emergencyNumber?: string;
  avatarUrl?: string;
}

export interface PatientProfileUser {
  id: string;
  name: string;
  email: string;
  role: 'patient' | 'staff' | 'admin';
  authProvider: 'local' | 'google';
  profileCompleted: boolean;
  avatarUrl: string;
}

/** Complete a patient's profile after Google sign-in (or after a partial save). */
export function completePatientProfile(
  input: PatientProfileInput,
): Promise<{ success: true; user: PatientProfileUser & ApiUser; navigation: Navigation; _links: ApiLinks }> {
  return apiFetch('/patients/profile', { method: 'PUT', body: input });
}

export function queueAppointments(filters: {
  status?: string;
  serviceId?: string;
  from?: string;
  to?: string;
} = {}): Promise<{ appointments: StaffAppointment[] }> {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.serviceId) params.set('serviceId', filters.serviceId);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  const qs = params.toString();
  return apiFetch(`/appointments${qs ? `?${qs}` : ''}`);
}

/** Staff/admin: link to the mirrored Google Calendar, only when sync is configured and on. */
export function getCalendarLink(): Promise<{ success: true; available: boolean; url: string }> {
  return apiFetch('/appointments/calendar-link');
}

export function confirmAppointment(id: string): Promise<{ appointment: StaffAppointment }> {
  return apiFetch(`/appointments/${id}/confirm`, { method: 'PATCH' });
}

export function declineAppointment(id: string, reason: string): Promise<{ appointment: StaffAppointment }> {
  return apiFetch(`/appointments/${id}/decline`, { method: 'PATCH', body: { reason } });
}

export function completeAppointment(
  id: string,
  clinical: { diagnosis?: string; prescription?: string; visitNotes?: string } = {},
  owner?: string,
): Promise<{ appointment: StaffAppointment; _links: ApiLinks }> {
  return apiFetch(`/appointments/${id}/complete`, {
    method: 'PATCH',
    body: clinical,
    headers: owner ? { 'X-Edit-Owner': owner } : {},
  });
}

/** Correct the clinical notes on an already-completed visit. */
export function updateAppointmentRecord(
  id: string,
  clinical: { diagnosis?: string; prescription?: string; visitNotes?: string },
  version: number,
  owner?: string,
): Promise<{ appointment: StaffAppointment; _links: ApiLinks }> {
  return apiFetch(`/appointments/${id}/record`, {
    method: 'PATCH',
    body: { ...clinical, version },
    headers: owner ? { 'X-Edit-Owner': owner } : {},
    handleConflict: true, // the visit screen shows the latest copy itself
  });
}

/** The three clinical sections a visit screen can lock. */
export type VisitLockSection = 'diagnosis' | 'prescription' | 'visitNotes';

export interface VisitSectionLock {
  section: VisitLockSection;
  /** Display name of the person editing it. */
  heldBy: string;
  expiresAt: string;
  /** True when this tab holds it. */
  mine: boolean;
}

export type VisitLocks = Record<VisitLockSection, VisitSectionLock | null>;

function lockHeaders(owner: string, nonce?: string): Record<string, string> {
  return {
    'X-Edit-Owner': owner,
    ...(nonce ? { 'X-Edit-Nonce': nonce } : {}),
  };
}

/** Who is editing each section right now. */
export function getVisitLocks(id: string, owner: string): Promise<{ locks: VisitLocks }> {
  return apiFetch(`/appointments/${id}/record/locks`, { headers: lockHeaders(owner) });
}

/** Claim all three sections when the visit screen opens. */
export function acquireVisitLocks(
  id: string,
  owner: string,
  nonce: string,
): Promise<{ locks: VisitLocks; blocked: VisitLockSection[]; heartbeatMs: number }> {
  return apiFetch(`/appointments/${id}/record/locks/acquire`, {
    method: 'POST',
    headers: lockHeaders(owner, nonce),
  });
}

/** Give the sections back (save, cancel, or leaving the screen). */
export function releaseVisitLocks(id: string, owner: string, nonce?: string): Promise<{ released: number }> {
  return apiFetch(`/appointments/${id}/record/locks/release`, {
    method: 'POST',
    headers: lockHeaders(owner, nonce),
  });
}

/** Records that take a whole-record lock while their editor is open. */
export type RecordLockResource = 'announcements' | 'services';

export interface RecordLockInfo {
  /** Display name of the person editing it. */
  heldBy: string;
  /** When the claim's lease runs out (ISO timestamp). */
  expiresAt: string;
  /** True when this account holds it (this tab or another one). */
  mine: boolean;
}

/** Who is editing one record right now. */
export function getRecordLock(
  resource: RecordLockResource,
  id: string,
  owner: string,
): Promise<{ lock: RecordLockInfo | null }> {
  return apiFetch(`/edit-locks/${resource}/${encodeURIComponent(id)}`, {
    headers: lockHeaders(owner),
  });
}

/** Claim the record when its editor opens. */
export function acquireRecordLock(
  resource: RecordLockResource,
  id: string,
  owner: string,
  nonce: string,
): Promise<{
  acquired: boolean;
  lock: RecordLockInfo | null;
  blocked: RecordLockInfo | null;
  heartbeatMs: number;
}> {
  return apiFetch(`/edit-locks/${resource}/${encodeURIComponent(id)}/acquire`, {
    method: 'POST',
    headers: lockHeaders(owner, nonce),
  });
}

/** Give the record back (save, cancel, or leaving the editor). */
export function releaseRecordLock(
  resource: RecordLockResource,
  id: string,
  owner: string,
  nonce?: string,
): Promise<{ released: number }> {
  return apiFetch(`/edit-locks/${resource}/${encodeURIComponent(id)}/release`, {
    method: 'POST',
    headers: lockHeaders(owner, nonce),
  });
}

/** Who is editing each record on a page, keyed by record id (one request). */
export function getRecordLocks(
  resource: RecordLockResource,
  ids: string[],
  owner: string,
): Promise<{ locks: Record<string, RecordLockInfo> }> {
  const query = ids.map((id) => encodeURIComponent(id)).join(',');
  return apiFetch(`/edit-locks/${resource}?ids=${query}`, { headers: lockHeaders(owner) });
}

export type AnnouncementCategory = 'schedule-change' | 'vaccination-day' | 'health-advisory' | 'general';

export interface AnnouncementImage {
  url: string;
  alt: string;
  /** UploadThing file key; only sent when saving. */
  key?: string;
}

export interface Announcement {
  id: string;
  version: number;
  title: string;
  body: string;
  category: AnnouncementCategory;
  images: AnnouncementImage[];
  pinned: boolean;
  publishedAt: string;
  createdAt?: string;
  updatedAt?: string;
  authorName?: string;
  authorRole?: 'admin' | 'staff' | '';
  updatedByName?: string;
}

export const CATEGORY_LABELS: Record<AnnouncementCategory, string> = {
  'schedule-change': 'Schedule Change',
  'vaccination-day': 'Vaccination Day',
  'health-advisory': 'Health Advisory',
  general: 'General',
};

export function listAnnouncements(): Promise<{ announcements: Announcement[] }> {
  return apiFetch('/announcements');
}

export function createAnnouncement(input: {
  title: string;
  body: string;
  category: AnnouncementCategory;
  pinned: boolean;
  images?: AnnouncementImage[];
}): Promise<{ announcement: Announcement }> {
  return apiFetch('/announcements', {
    method: 'POST',
    body: input,
    headers: idempotencyHeaders('/announcements', input),
  });
}

export function updateAnnouncement(
  id: string,
  input: Partial<{
    title: string;
    body: string;
    category: AnnouncementCategory;
    pinned: boolean;
    active: boolean;
    images: AnnouncementImage[];
  }>,
  version: number,
  owner?: string,
): Promise<{ announcement: Announcement }> {
  return apiFetch(`/announcements/${id}`, {
    method: 'PATCH',
    body: { ...input, version },
    headers: owner ? { 'X-Edit-Owner': owner } : {},
    handleConflict: true, // the editor syncs to the latest copy that comes back in the 409
  });
}

/**
 * Asks the server whether the announcement moved past `since`. Unchanged -> a tiny reply;
 * changed -> the latest data. Used by the open editor to sync without a page reload.
 */
export function syncAnnouncement(
  id: string,
  since: number,
): Promise<{ changed: boolean; version: number; announcement?: Announcement }> {
  return apiFetch(`/sync/announcements/${encodeURIComponent(id)}?since=${since}`);
}

export function deleteAnnouncement(id: string): Promise<{ success: boolean }> {
  return apiFetch(`/announcements/${id}`, { method: 'DELETE' });
}

export type NotificationType =
  | 'appointment-confirmed'
  | 'appointment-declined'
  | 'appointment-cancelled'
  | 'new-request'
  | 'new-announcement'
  | 'reminder';

export interface NotificationItem {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  /** `target` names the screen the notification opens. */
  _links?: ApiLinks;
  read: boolean;
  createdAt: string;
}

export function listNotifications(): Promise<{ unread: number; notifications: NotificationItem[] }> {
  return apiFetch('/notifications');
}

export function markNotificationRead(id: string): Promise<{ notification: NotificationItem }> {
  return apiFetch(`/notifications/${id}/read`, { method: 'PATCH' });
}

export function markAllNotificationsRead(): Promise<{ success: boolean }> {
  return apiFetch('/notifications/read-all', { method: 'POST' });
}

/** Emergency walk-in: only the name is required; the rest is completed later. */
export interface WalkInNewPatient {
  fullName: string;
  email?: string;
  birthdate?: string;
  sex?: 'Female' | 'Male' | 'Other' | 'Prefer not to say';
  address?: string;
  householdNumber?: string;
  contactNumber?: string;
  philHealthNumber?: string;
  emergencyName?: string;
  emergencyNumber?: string;
}

export function lookupPatient(email: string): Promise<{ patient: { id: string; name: string; email: string } }> {
  return apiFetch(`/appointments/lookup-patient?email=${encodeURIComponent(email)}`);
}

export function walkInAppointment(input: {
  serviceId: string;
  timePreference?: string;
  notes?: string;
  patientEmail?: string;
  newPatient?: WalkInNewPatient;
  /** Create a new record even though a patient with the same name exists. */
  allowDuplicate?: boolean;
}): Promise<{ appointment: StaffAppointment; passwordSetup?: 'emailed' | 'none'; emailSent?: boolean }> {
  return apiFetch('/appointments/walk-in', {
    method: 'POST',
    body: input,
    headers: idempotencyHeaders('/appointments/walk-in', input),
  });
}

export interface PatientSummary {
  id: string;
  name: string;
  email: string;
  contactNumber: string;
  householdNumber: string;
  active: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface PatientVisit {
  id: string;
  version: number;
  service: { id: string; name: string } | string;
  day: string;
  status: StaffAppointment['status'];
  diagnosis: string;
  prescription: string;
  visitNotes: string;
  createdAt: string;
  updatedAt?: string;
  updatedByName?: string;
}

/** Everything the "complete visit" page shows: this visit plus the patient's chart. */
export interface VisitContext {
  appointment: PatientVisit & { timePreference: 'morning' | 'afternoon' | 'any'; notes: string };
  patient: PatientDetail;
  visits: PatientVisit[];
  _links?: ApiLinks;
}

export function getVisitContext(appointmentId: string): Promise<VisitContext> {
  return apiFetch(`/appointments/${encodeURIComponent(appointmentId)}/visit`);
}

export const BLOOD_TYPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;

export interface Immunization {
  name: string;
  /** YYYY-MM-DD, or empty when unknown. */
  date: string;
  note: string;
}

/** Clinical background entered by staff; patients see it read-only. */
export interface MedicalProfile {
  bloodType: '' | (typeof BLOOD_TYPES)[number];
  allergies: string[];
  conditions: string[];
  medications: string[];
  immunizations: Immunization[];
  recordedAt: string | null;
}

export type MedicalProfileInput = Omit<MedicalProfile, 'recordedAt'>;

export interface PatientDetail {
  id: string;
  version: number;
  name: string;
  email: string;
  birthdate: string;
  sex: string;
  address: string;
  barangay: string;
  householdNumber: string;
  contactNumber: string;
  philHealthNumber: string;
  emergencyName: string;
  emergencyNumber: string;
  active: boolean;
  authProvider: 'local' | 'google';
  profileCompleted: boolean;
  avatarUrl: string;
  medical: MedicalProfile;
  createdAt: string;
  updatedAt?: string;
  updatedByName?: string;
}

export interface PatientRecordInput {
  fullName?: string;
  birthdate?: string;
  sex?: 'Female' | 'Male' | 'Other' | 'Prefer not to say' | '';
  address?: string;
  barangay?: string;
  householdNumber?: string;
  contactNumber?: string;
  philHealthNumber?: string;
  emergencyName?: string;
  emergencyNumber?: string;
}

export function listPatients(search = ''): Promise<{ patients: PatientSummary[] }> {
  const qs = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
  return apiFetch(`/patients${qs}`);
}

export function getPatient(id: string): Promise<{ patient: PatientDetail; visits: PatientVisit[] }> {
  return apiFetch(`/patients/${id}`);
}

/** Optional emails a patient controls from Settings. Verification and reset codes are never affected. */
export interface EmailPreferences {
  announcements: boolean;
  appointments: boolean;
}

export function getEmailPreferences(): Promise<{ preferences: EmailPreferences }> {
  return apiFetch('/patients/email-preferences');
}

export function updateEmailPreferences(
  input: Partial<EmailPreferences>,
): Promise<{ preferences: EmailPreferences }> {
  return apiFetch('/patients/email-preferences', { method: 'PUT', body: input });
}

/** The signed-in patient's own chart. */
export function getMyPatientProfile(): Promise<{ patient: PatientDetail }> {
  return apiFetch('/patients/profile');
}

/** Staff/admin corrections to a patient chart. */
/**
 * Admin only, superadmin PIN required. The account is anonymized: personal
 * data and login are removed, upcoming visits cancelled, past visits kept for
 * reports without clinical notes.
 */
export function deletePatientAccount(
  id: string,
  pin: string,
): Promise<{ success: true; cancelled: number; keptVisits: number; _links: ApiLinks }> {
  return apiFetch(`/patients/${id}/delete`, {
    method: 'POST',
    headers: pinHeader(pin),
  });
}

export function updatePatientRecord(
  id: string,
  input: PatientRecordInput,
  version: number,
): Promise<{ patient: PatientDetail }> {
  return apiFetch(`/patients/${id}`, { method: 'PATCH', body: { ...input, version }, handleConflict: true });
}

/** Staff/admin: replace a patient's medical profile. */
export function updatePatientMedical(
  id: string,
  input: MedicalProfileInput,
  version: number,
): Promise<{ patient: PatientDetail }> {
  return apiFetch(`/patients/${id}/medical`, { method: 'PATCH', body: { ...input, version }, handleConflict: true });
}

export type ReportRange = 'today' | 'week' | 'month';
export type ReportKind = 'visits' | 'status' | 'patients';

export interface ReportRangeMeta {
  /** Preset the server resolved; null when a legacy `days` window was used. */
  range: ReportRange | null;
  days: number;
  from: string;
  to: string;
}

export interface VisitsPerServiceRow {
  serviceId: string;
  serviceName: string;
  count: number;
}

export function visitsPerService(
  range: ReportRange = 'month',
): Promise<ReportRangeMeta & { total: number; rows: VisitsPerServiceRow[] }> {
  return apiFetch(`/reports/visits-per-service?range=${range}`);
}

export interface AppointmentsByStatusTotals {
  pending: number;
  confirmed: number;
  declined: number;
  completed: number;
  cancelled: number;
  total: number;
}

export interface AppointmentsByStatusRow extends AppointmentsByStatusTotals {
  serviceId: string;
  serviceName: string;
}

export function appointmentsByStatus(
  range: ReportRange = 'month',
): Promise<ReportRangeMeta & { totals: AppointmentsByStatusTotals; rows: AppointmentsByStatusRow[] }> {
  return apiFetch(`/reports/appointments-by-status?range=${range}`);
}

export interface PatientReportRow {
  id: string;
  name: string;
  age: number | null;
  sex: string;
  address: string;
  barangay: string;
  contactNumber: string;
  householdNumber: string;
  lastVisit: string | null;
  registeredAt: string | null;
}

export interface MonthlyTrendMonth {
  /** `YYYY-MM`, the same prefix stored in an appointment's `day`. */
  key: string;
  label: string;
  year: number;
  /** Completed visits in this month across every service. */
  total: number;
}

export interface MonthlyTrendSeries {
  serviceId: string;
  serviceName: string;
  /** One entry per month, in `months` order. */
  values: number[];
  total: number;
}

/** Completed visits per service for the last six months (top three services). */
export function monthlyTrends(): Promise<{
  months: MonthlyTrendMonth[];
  series: MonthlyTrendSeries[];
}> {
  return apiFetch('/reports/monthly-trends');
}

export function patientReport(
  range: ReportRange = 'month',
): Promise<
  ReportRangeMeta & { total: number; newInPeriod: number; seenInPeriod: number; rows: PatientReportRow[] }
> {
  return apiFetch(`/reports/patients?range=${range}`);
}

/** Downloads a report as a real PDF through the authenticated API. */
export async function downloadReportPdf(report: ReportKind, range: ReportRange): Promise<void> {
  const token = getSession()?.token;
  const res = await fetch(`${API_BASE}/reports/export.pdf?report=${report}&range=${range}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    let message = `Export failed (${res.status}).`;
    try {
      const data = (await res.json()) as { message?: string };
      if (data.message) message = data.message;
    } catch {
      // The error body was not JSON; keep the status message.
    }
    throw new ApiError(res.status, message);
  }

  const disposition = res.headers.get('Content-Disposition') ?? '';
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `healthcentria-${report}-${range}.pdf`;
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Downloads the visits-per-service report as CSV through the authenticated API. */
export interface SheetsExportResult {
  success: true;
  /** Direct link to the new tab. Only people the spreadsheet is shared with can open it. */
  url: string;
  tab: string;
  rows?: number;
}

/** Writes the visits-per-service report to a new tab in the export spreadsheet. */
export function exportVisitsToSheets(days = 30): Promise<SheetsExportResult> {
  return apiFetch(`/reports/visits-per-service/sheets?days=${days}`, { method: 'POST' });
}

export async function downloadVisitsCsv(days = 30): Promise<void> {
  const token = getSession()?.token;
  const res = await fetch(`${API_BASE}/reports/visits-per-service/export?days=${days}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    let message = `Export failed (${res.status}).`;
    try {
      const data = (await res.json()) as { message?: string };
      if (data?.message) message = data.message;
    } catch {
      // keep the status-based message
    }
    throw new ApiError(res.status, message);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const match = /filename="([^"]+)"/.exec(disposition);
  link.href = url;
  link.download = match?.[1] ?? `healthcentria-visits-${days}-days.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export interface ExportRecipient {
  id: string;
  name: string;
  email: string;
  role: 'staff' | 'admin';
}

export interface ExportRecipientOptions {
  success: true;
  recipients: ExportRecipient[];
  /** SU_EMAIL is set on the server, so the superadmin always gets the link. */
  superadminNotified: boolean;
  driveReady: boolean;
  /** Why Drive can't be used right now ('' when ready). */
  driveMessage: string;
  /** Folder chosen in Admin Settings ('' when Drive isn't ready). */
  driveFolderName: string;
}

/** Active staff and admins that can be picked to receive a PDF's Drive link. */
export function listExportRecipients(): Promise<ExportRecipientOptions> {
  return apiFetch('/reports/export-recipients');
}

export interface PdfExportResult {
  fileName: string;
  /** 'off' = the exporter unticked "Upload to Google Drive" (download only). */
  driveStatus: 'uploaded' | 'skipped' | 'failed' | 'off';
  driveLink: string;
  driveMessage: string;
  emailedCount: number;
}

export interface PdfExportOptions {
  /** Staff/admin IDs who get the Drive link by email. Ignored when not uploading. */
  recipients: string[];
  /** False = download only: no Drive upload, no sharing, no emails. */
  uploadToDrive: boolean;
}

/**
 * Turns a failed response into an ApiError that keeps the code and extra fields,
 * which the superadmin PIN dialog needs (APPROVAL_REQUIRED, PIN_INCORRECT, ...).
 */
async function responseError(res: Response, what: string): Promise<ApiError> {
  let body: ({ message?: string; errors?: Record<string, string[]>; code?: string } & Record<string, unknown>) | null =
    null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return new ApiError(
    res.status,
    body?.message ?? `${what} (${res.status}).`,
    body?.errors,
    body?.code,
    body ?? undefined,
  );
}

/** POSTs, downloads the returned PDF, and reports what happened with Drive and email. */
async function downloadPdf(
  path: string,
  { recipients, uploadToDrive }: PdfExportOptions,
  extra: { body?: Record<string, unknown>; headers?: Record<string, string> } = {},
): Promise<PdfExportResult> {
  const token = getSession()?.token;
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extra.headers,
    },
    body: JSON.stringify({ ...extra.body, recipients: uploadToDrive ? recipients : [], uploadToDrive }),
  });
  if (!res.ok) throw await responseError(res, 'Export failed');
  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const fileName = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'healthcentria-report.pdf';
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);

  const status = res.headers.get('X-Drive-Status');
  return {
    fileName,
    driveStatus: status === 'uploaded' || status === 'failed' || status === 'off' ? status : 'skipped',
    driveLink: res.headers.get('X-Drive-Link') ?? '',
    driveMessage: decodeURIComponent(res.headers.get('X-Drive-Message') ?? ''),
    emailedCount: Number(res.headers.get('X-Emailed-Count') ?? 0) || 0,
  };
}

/** Visits-per-service PDF: downloads it and, if chosen, uploads to Drive and emails the link. */
export function exportVisitsPdf(days: number, options: PdfExportOptions): Promise<PdfExportResult> {
  return downloadPdf(`/reports/visits-per-service/pdf?days=${days}`, options);
}

export function overview(): Promise<{
  today: number;
  pending: number;
  totalPatients: number;
  activeStaff?: number;
}> {
  return apiFetch('/reports/overview');
}

export interface StaffAccount {
  id: string;
  version: number;
  name: string;
  email: string;
  role: 'staff' | 'admin';
  active: boolean;
  /** Capabilities granted to a staff account. Admins always have all of them. */
  permissions: string[];
  createdAt: string;
  updatedAt?: string;
}

export function listStaffAccounts(): Promise<{ accounts: StaffAccount[] }> {
  return apiFetch('/staff-accounts');
}

export function createStaffAccount(input: {
  fullName: string;
  email: string;
  password: string;
  role?: 'staff' | 'admin';
  permissions?: string[];
}, pin?: string): Promise<{ account: StaffAccount }> {
  return apiFetch('/staff-accounts', {
    method: 'POST',
    body: input,
    headers: {
      ...idempotencyHeaders('/staff-accounts', { ...input, password: '' }),
      ...(pin ? pinHeader(pin) : {}),
    },
  });
}

export function updateStaffAccount(
  id: string,
  input: Partial<{
    fullName: string;
    role: 'staff' | 'admin';
    active: boolean;
    permissions: string[];
    password: string;
  }>,
  version: number,
  pin?: string,
): Promise<{ account: StaffAccount }> {
  return apiFetch(`/staff-accounts/${id}`, {
    method: 'PATCH',
    body: { ...input, version },
    ...(pin ? { headers: pinHeader(pin) } : {}),
  });
}

/** The signed-in staff/admin account, as returned by the self-service endpoints. */
export interface MyAccount {
  id: string;
  name: string;
  email: string;
  role: 'staff' | 'admin';
  contactNumber: string;
  authProvider: 'local' | 'google';
  permissions: string[];
  avatarUrl?: string;
}

export function getMyAccount(): Promise<{ user: MyAccount }> {
  return apiFetch('/auth/me');
}

export function updateMyAccount(input: {
  fullName?: string;
  contactNumber?: string;
  avatarUrl?: string;
}): Promise<{ user: MyAccount }> {
  return apiFetch('/auth/me', { method: 'PATCH', body: input });
}

export function changeMyPassword(input: {
  currentPassword: string;
  newPassword: string;
}): Promise<{ success: boolean }> {
  return apiFetch('/auth/change-password', { method: 'POST', body: input });
}

export interface AuthSettings {
  googleSignInEnabled: boolean;
  recaptchaEnabled: boolean;
  /** Announcement, appointment-update and reminder emails. Security codes ignore it. */
  notificationEmailsEnabled: boolean;
  /** Off blocks new Google Sheets exports; existing tabs stay. */
  googleSheetsEnabled: boolean;
  /** Off stops PDF uploads to Google Drive (and the emailed links). */
  googleDriveEnabled: boolean;
  /** Off blocks new announcement image uploads; existing images keep showing. */
  uploadthingEnabled: boolean;
  /** False when the server has no upload token. */
  uploadthingConfigured: boolean;
  /** False when the server has no Google OAuth credentials — the switch then has no effect. */
  googleConfigured: boolean;
  updatedAt: string | null;
}

export interface GoogleIntegrationSettings {
  clientIdMasked: string;
  clientSecretMasked: string;
  source: 'custom' | 'default';
}

export function getGoogleIntegrationSettings(): Promise<{ success: true } & GoogleIntegrationSettings> {
  return apiFetch('/admin/settings/google');
}

export function updateGoogleIntegrationSettings(
  input: {
    clientId?: string;
    clientSecret?: string;
  },
  pin: string,
): Promise<{ success: true } & GoogleIntegrationSettings> {
  return apiFetch('/admin/settings/google', { method: 'PUT', body: input, headers: pinHeader(pin) });
}

/**
 * Asks Google whether this Client ID + Client Secret pair is real. Saves nothing.
 * A blank field means "use the active value".
 */
export function testGoogleIntegrationSettings(input: {
  clientId?: string;
  clientSecret?: string;
}): Promise<{ success: true; message: string }> {
  return apiFetch('/admin/settings/google/test', { method: 'POST', body: input });
}

export function resetGoogleIntegrationSettings(pin: string): Promise<{ success: true } & GoogleIntegrationSettings> {
  return apiFetch('/admin/settings/google', { method: 'DELETE', headers: pinHeader(pin) });
}

export interface RecaptchaIntegrationSettings {
  siteKeyMasked: string;
  secretKeyMasked: string;
  source: 'custom' | 'default';
  /** False when neither the database nor .env has both keys. */
  configured: boolean;
}

export function getRecaptchaIntegrationSettings(): Promise<{ success: true } & RecaptchaIntegrationSettings> {
  return apiFetch('/admin/settings/recaptcha');
}

export function updateRecaptchaIntegrationSettings(
  input: {
    siteKey?: string;
    secretKey?: string;
    /** A challenge solved with the new site key; the server checks it with the new secret before saving. */
    testToken: string;
  },
  pin: string,
): Promise<{ success: true } & RecaptchaIntegrationSettings> {
  return apiFetch('/admin/settings/recaptcha', { method: 'PUT', body: input, headers: pinHeader(pin) });
}

export function resetRecaptchaIntegrationSettings(pin: string): Promise<{ success: true } & RecaptchaIntegrationSettings> {
  return apiFetch('/admin/settings/recaptcha', { method: 'DELETE', headers: pinHeader(pin) });
}

export interface AssistantIntegrationSettings {
  accountIdMasked: string;
  tokenMasked: string;
  model: string;
  /** True when an admin chose the model; false = the server default. */
  modelCustom: boolean;
  enabled: boolean;
  source: 'custom' | 'default';
  /** False when neither the database nor the server defaults have an account ID and token. */
  configured: boolean;
}

export function getAssistantIntegrationSettings(): Promise<{ success: true } & AssistantIntegrationSettings> {
  return apiFetch('/admin/settings/ai');
}

export function updateAssistantIntegrationSettings(
  input: { accountId?: string; apiToken?: string; model?: string; enabled?: boolean },
  pin: string,
): Promise<{ success: true } & AssistantIntegrationSettings> {
  return apiFetch('/admin/settings/ai', { method: 'PUT', body: input, headers: pinHeader(pin) });
}

export function resetAssistantIntegrationSettings(pin: string): Promise<{ success: true } & AssistantIntegrationSettings> {
  return apiFetch('/admin/settings/ai', { method: 'DELETE', headers: pinHeader(pin) });
}

/** Sends a one-line test request to Cloudflare with the active credentials. */
export function testAssistantIntegration(
  input: { accountId?: string; apiToken?: string; model?: string } = {},
): Promise<{ success: true; message: string; model: string }> {
  return apiFetch('/admin/settings/ai/test', { method: 'POST', body: input });
}

export interface UploadThingIntegrationSettings {
  tokenMasked: string;
  source: 'custom' | 'default';
  /** False when neither the database nor the server defaults have a token. */
  configured: boolean;
}

export function getUploadThingIntegrationSettings(): Promise<{ success: true } & UploadThingIntegrationSettings> {
  return apiFetch('/admin/settings/uploadthing');
}

export function updateUploadThingIntegrationSettings(
  input: { token: string },
  pin: string,
): Promise<{ success: true } & UploadThingIntegrationSettings> {
  return apiFetch('/admin/settings/uploadthing', { method: 'PUT', body: input, headers: pinHeader(pin) });
}

export function resetUploadThingIntegrationSettings(
  pin: string,
): Promise<{ success: true } & UploadThingIntegrationSettings> {
  return apiFetch('/admin/settings/uploadthing', { method: 'DELETE', headers: pinHeader(pin) });
}

export interface EmailIntegrationSettings {
  host: string;
  port: number;
  userMasked: string;
  passwordSet: boolean;
  fromAddress: string;
  source: 'custom' | 'default';
  /** False when neither the database nor .env has usable SMTP values. */
  configured: boolean;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestError: string;
}

export function getEmailIntegrationSettings(): Promise<{ success: true } & EmailIntegrationSettings> {
  return apiFetch('/admin/settings/email');
}

export function updateEmailIntegrationSettings(
  input: {
    host?: string;
    port?: number;
    user?: string;
    password?: string;
    fromAddress?: string;
  },
  pin: string,
): Promise<{ success: true } & EmailIntegrationSettings> {
  return apiFetch('/admin/settings/email', { method: 'PUT', body: input, headers: pinHeader(pin) });
}

export function resetEmailIntegrationSettings(pin: string): Promise<{ success: true } & EmailIntegrationSettings> {
  return apiFetch('/admin/settings/email', { method: 'DELETE', headers: pinHeader(pin) });
}

export function testEmailDelivery(
  input: { to?: string; host?: string; port?: number; user?: string; password?: string; fromAddress?: string } = {},
): Promise<{
  success: true;
  to: string;
  message: string;
}> {
  return apiFetch('/admin/settings/email/test', { method: 'POST', body: input });
}

export interface GoogleCalendarSettings {
  configured: boolean;
  enabled: boolean;
  calendarId: string;
  timezone: string;
  pending: number;
  failed: number;
  synced: number;
  lastSyncedAt: string | null;
  lastError: string;
}

export interface CalendarSyncSummary {
  total: number;
  ok: number;
  failed: number;
  skipped: number;
}

export function getGoogleCalendarSettings(): Promise<{ success: true } & GoogleCalendarSettings> {
  return apiFetch('/admin/settings/google-calendar');
}

export function updateGoogleCalendarSettings(
  input: { enabled: boolean },
  pin: string,
): Promise<{ success: true } & GoogleCalendarSettings> {
  return apiFetch('/admin/settings/google-calendar', { method: 'PATCH', body: input, headers: pinHeader(pin) });
}

export function testGoogleCalendarConnection(): Promise<{
  success: true;
  calendarId: string;
  timezone: string;
}> {
  return apiFetch('/admin/settings/google-calendar/test', { method: 'POST' });
}

export function syncGoogleCalendar(): Promise<{
  success: true;
  retried: CalendarSyncSummary;
  upcoming: CalendarSyncSummary;
  status: GoogleCalendarSettings;
}> {
  return apiFetch('/admin/settings/google-calendar/sync', { method: 'POST' });
}

export interface GoogleSheetsSettings {
  /** True when a spreadsheet ID and the service account are both set. */
  configured: boolean;
  spreadsheetId: string;
  spreadsheetUrl: string;
  source: 'custom' | 'default';
  defaultSet: boolean;
  serviceAccountEmail: string;
  serviceAccountConfigured: boolean;
}

export function getGoogleSheetsSettings(): Promise<{ success: true } & GoogleSheetsSettings> {
  return apiFetch('/admin/settings/google-sheets');
}

/** Tested (open + add/delete a tab) on the server before it is saved. */
export function updateGoogleSheetsSettings(
  input: { spreadsheetId: string },
  pin: string,
): Promise<{ success: true } & GoogleSheetsSettings> {
  return apiFetch('/admin/settings/google-sheets', { method: 'PUT', body: input, headers: pinHeader(pin) });
}

export function resetGoogleSheetsSettings(pin: string): Promise<{ success: true } & GoogleSheetsSettings> {
  return apiFetch('/admin/settings/google-sheets', { method: 'DELETE', headers: pinHeader(pin) });
}

export function testGoogleSheetsConnection(): Promise<{ success: true; title: string; url: string }> {
  return apiFetch('/admin/settings/google-sheets/test', { method: 'POST' });
}

export interface GoogleDriveSettings {
  /** An OAuth Client ID + secret is set (custom in Settings, or the .env default). */
  clientConfigured: boolean;
  clientIdMasked: string;
  clientSecretMasked: string;
  credentialsSource: 'custom' | 'default';
  connected: boolean;
  /** Google rejected the stored token (e.g. the 7-day limit of a Testing app). */
  needsReconnect: boolean;
  /** Connected before full Drive access was requested: reconnect once to choose a folder. */
  scopeUpgradeNeeded: boolean;
  accountEmail: string;
  connectedAt: string | null;
  folderId: string;
  folderName: string;
  folderUrl: string;
  /** 'custom' = pasted in Settings; 'default' = the .env folder or "HealthCentria Reports". */
  folderSource: 'custom' | 'default';
  lastUploadAt: string | null;
  lastError: string;
  redirectUri: string;
}

export function getGoogleDriveSettings(): Promise<{ success: true } & GoogleDriveSettings> {
  return apiFetch('/admin/settings/google-drive');
}

/** Returns Google's consent URL; the page then navigates there. */
/** Finish connecting Drive with the values Google returned to this app. */
export function completeGoogleDriveConnect(input: {
  code?: string;
  state?: string;
  error?: string;
}): Promise<{ success: true; message: string; _links: ApiLinks }> {
  return apiFetch('/admin/settings/google-drive/callback', { method: 'POST', body: input });
}

export function startGoogleDriveConnect(pin: string): Promise<{ success: true; _links: { authorize: ApiLink } }> {
  return apiFetch('/admin/settings/google-drive/connect', { method: 'POST', headers: pinHeader(pin) });
}

export function disconnectGoogleDrive(pin: string): Promise<{ success: true } & GoogleDriveSettings> {
  return apiFetch('/admin/settings/google-drive/connection', { method: 'DELETE', headers: pinHeader(pin) });
}

/** Folder ID or drive.google.com link. The server checks the account can add files there first. */
export function updateGoogleDriveFolder(folder: string, pin: string): Promise<{ success: true } & GoogleDriveSettings> {
  return apiFetch('/admin/settings/google-drive/folder', {
    method: 'PUT',
    body: { folder },
    headers: pinHeader(pin),
  });
}

/** Back to the .env folder, or HealthCentria's own "HealthCentria Reports" folder. */
export function resetGoogleDriveFolder(pin: string): Promise<{ success: true } & GoogleDriveSettings> {
  return apiFetch('/admin/settings/google-drive/folder', { method: 'DELETE', headers: pinHeader(pin) });
}

export function testGoogleDriveUpload(): Promise<{ success: true; folderName: string; folderUrl: string }> {
  return apiFetch('/admin/settings/google-drive/test', { method: 'POST' });
}

/**
 * Public: the login button reads the active client ID at runtime. The client ID
 * is public by design; the secret is never returned by this endpoint.
 */
export async function getGoogleAuthConfig(): Promise<{ clientId: string }> {
  const res = await fetch(`${API_BASE}/auth/google/config`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Request failed (${res.status}).`);
  return res.json() as Promise<{ clientId: string }>;
}

/**
 * Public, unauthenticated: the login page uses it to hide the Google button
 * while an admin has Google sign-in switched off.
 */
export async function getPublicSettings(): Promise<{
  googleSignInEnabled: boolean;
  recaptchaEnabled: boolean;
  uploadthingEnabled: boolean;
  /** Public site key; empty when the server has none configured. */
  recaptchaSiteKey: string;
}> {
  const res = await fetch(`${API_BASE}/settings/public`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Request failed (${res.status}).`);
  return res.json();
}

export function getAuthSettings(): Promise<{ settings: AuthSettings }> {
  return apiFetch('/settings');
}

export function updateAuthSettings(
  input: Partial<
    Pick<
      AuthSettings,
      | 'googleSignInEnabled'
      | 'recaptchaEnabled'
      | 'notificationEmailsEnabled'
      | 'googleSheetsEnabled'
      | 'googleDriveEnabled'
      | 'uploadthingEnabled'
    >
  >,
  pin: string,
): Promise<{ settings: AuthSettings }> {
  return apiFetch('/settings', { method: 'PATCH', body: input, headers: pinHeader(pin) });
}

/** Records the sign-out server-side before the client drops the token. */
export function logoutRequest(): Promise<{ success: boolean; _links?: ApiLinks }> {
  return apiFetch('/auth/logout', { method: 'POST' });
}

/* ------------------------------------------------------------- activity --- */

export type ActivityCategory =
  | 'auth'
  | 'appointments'
  | 'clinical'
  | 'people'
  | 'content'
  | 'configuration'
  | 'system';

export const ACTIVITY_CATEGORY_LABELS: Record<ActivityCategory, string> = {
  auth: 'Sign-in',
  appointments: 'Appointments',
  clinical: 'Clinical',
  people: 'People',
  content: 'Content',
  configuration: 'Configuration',
  system: 'System',
};

export interface ActivityChange {
  field: string;
  from: string;
  to: string;
}

export interface ActivityEntry {
  id: string;
  action: string;
  category: ActivityCategory;
  actor: { id: string | null; name: string; role: '' | 'patient' | 'staff' | 'admin' };
  target: { type: string; id: string; label: string; role: '' | 'patient' | 'staff' | 'admin' };
  changes: ActivityChange[];
  outcome: 'success' | 'failed';
  ip: string;
  userAgent: string;
  detail: string;
  createdAt: string;
}

export interface ActivityFilters {
  category?: ActivityCategory | 'all';
  action?: string;
  actor?: string;
  targetType?: string;
  targetId?: string;
  outcome?: 'success' | 'failed';
  q?: string;
  from?: string;
  to?: string;
  page?: number;
  limit?: number;
}

export interface ActivityPage {
  entries: ActivityEntry[];
  total: number;
  page: number;
  limit: number;
  pages: number;
  retentionDays: number;
}

function activityQuery(filters: ActivityFilters): string {
  const params = new URLSearchParams();
  if (filters.category && filters.category !== 'all') params.set('category', filters.category);
  if (filters.action) params.set('action', filters.action);
  if (filters.actor) params.set('actor', filters.actor);
  if (filters.targetType) params.set('targetType', filters.targetType);
  if (filters.targetId) params.set('targetId', filters.targetId);
  if (filters.outcome) params.set('outcome', filters.outcome);
  if (filters.q) params.set('q', filters.q);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (filters.page) params.set('page', String(filters.page));
  if (filters.limit) params.set('limit', String(filters.limit));
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/** Admin: the full log. */
export function listActivity(filters: ActivityFilters = {}): Promise<ActivityPage> {
  return apiFetch(`/activity${activityQuery(filters)}`);
}

/** Staff: work events plus their own sign-ins. */
export function listMyActivity(filters: ActivityFilters = {}): Promise<ActivityPage> {
  return apiFetch(`/activity/mine${activityQuery(filters)}`);
}

/** Patient: only entries about their own record. */
export function listOwnActivity(filters: ActivityFilters = {}): Promise<ActivityPage> {
  return apiFetch(`/activity/me${activityQuery(filters)}`);
}

export function activitySummary(): Promise<{
  today: number;
  failedSignIns: number;
  recordsEdited: number;
  stored: number;
}> {
  return apiFetch('/activity/summary');
}

export function activityPolicy(): Promise<{
  retentionDays: number;
  cutoff: string;
  oldest: string | null;
}> {
  return apiFetch('/activity/policy');
}

export function purgeActivity(): Promise<{
  deleted: number;
  cutoff: string;
  retentionDays: number;
}> {
  return apiFetch('/activity/purge', { method: 'POST', body: { confirm: true } });
}

/** Downloads the current filtered view as CSV through the authenticated API. */
/** Admin: activity log PDF for the current filters (max 2,000 rows); optionally uploaded to Drive and emailed. */
export function exportActivityPdf(filters: ActivityFilters, options: PdfExportOptions): Promise<PdfExportResult> {
  return downloadPdf(`/activity/export/pdf${activityQuery(filters)}`, options);
}

/** Admin: writes the filtered activity log to a new tab in the export spreadsheet. */
export function exportActivityToSheets(filters: ActivityFilters = {}): Promise<SheetsExportResult> {
  return apiFetch(`/activity/export/sheets${activityQuery(filters)}`, { method: 'POST' });
}

export async function downloadActivityCsv(filters: ActivityFilters = {}): Promise<void> {
  const token = getSession()?.token;
  const res = await fetch(`${API_BASE}/activity/export${activityQuery(filters)}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    let message = `Export failed (${res.status}).`;
    try {
      const data = (await res.json()) as { message?: string };
      if (data?.message) message = data.message;
    } catch {
      // keep the status-based message
    }
    throw new ApiError(res.status, message);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `activity-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/* ------------------------------------------------------------- assistant --- */

export interface AssistantMessage {
  role: 'user' | 'assistant';
  content: string;
}

export function assistantStatus(): Promise<{ enabled: boolean; configured: boolean }> {
  return apiFetch('/assistant/status');
}

/** Sends the running chat (kept in the page, never stored) and returns the assistant's reply. */
export async function assistantChat(messages: AssistantMessage[]): Promise<string> {
  const r = await apiFetch<{ reply: string }>('/assistant/chat', { method: 'POST', body: { messages } });
  return r.reply;
}

/* --------------------------------------------------------------- backups --- */

export interface BackupRun {
  startedAt: string;
  finishedAt: string | null;
  ok: boolean;
  trigger: 'manual' | 'schedule';
  fileName: string;
  bytes: number;
  collections: number;
  documents: number;
  durationMs: number;
  error: string;
}

export interface BackupFile {
  name: string;
  bytes: number;
  createdAt: string;
}

export interface BackupSettings {
  enabled: boolean;
  frequency: 'daily' | 'weekly';
  hour: number;
  dayOfWeek: number;
  retention: number;
  directory: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: '' | 'success' | 'failed';
  lastError: string;
  lastFile: string;
  lastBytes: number;
  lastDocuments: number;
  history: BackupRun[];
  files: BackupFile[];
}

export function getBackupSettings(): Promise<BackupSettings> {
  return apiFetch('/admin/settings/backup');
}

export function updateBackupSettings(
  input: Partial<Pick<BackupSettings, 'enabled' | 'frequency' | 'hour' | 'dayOfWeek' | 'retention'>>,
  pin: string,
): Promise<BackupSettings> {
  return apiFetch('/admin/settings/backup', {
    method: 'PUT',
    headers: pinHeader(pin),
    body: input,
  });
}

export function runBackupNow(pin: string): Promise<BackupSettings & { run: BackupRun }> {
  return apiFetch('/admin/settings/backup/run', {
    method: 'POST',
    headers: pinHeader(pin),
  });
}

export function deleteBackupFile(
  name: string,
  pin: string,
): Promise<{ success: true; deleted: string; files: BackupFile[] }> {
  return apiFetch(`/admin/settings/backup/${encodeURIComponent(name)}`, {
    method: 'DELETE',
    headers: pinHeader(pin),
  });
}

/** Streams one snapshot through the authenticated API and saves it locally. */
/** Tables inside one backup, with record counts (for the export picker). */
export function listBackupTables(name: string): Promise<{ createdAt: string; tables: Array<{ name: string; count: number }> }> {
  return apiFetch(`/admin/settings/backup/${encodeURIComponent(name)}/tables`);
}

const backupExportPath = (name: string, kind: 'csv' | 'sheets' | 'pdf') =>
  `/admin/settings/backup/${encodeURIComponent(name)}/export/${kind}`;

/** Backup tables as a ZIP of CSV files. Needs the superadmin PIN. */
export async function exportBackupCsv(name: string, tables: string[], pin: string): Promise<void> {
  const token = getSession()?.token;
  const res = await fetch(`${API_BASE}${backupExportPath(name, 'csv')}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...pinHeader(pin),
    },
    body: JSON.stringify({ tables }),
  });
  if (!res.ok) throw await responseError(res, 'Export failed');
  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'healthcentria-backup-csv.zip';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** Backup tables as tabs in the export spreadsheet. Needs the superadmin PIN. */
export function exportBackupToSheets(name: string, tables: string[], pin: string): Promise<SheetsExportResult> {
  return apiFetch(backupExportPath(name, 'sheets'), { method: 'POST', body: { tables }, headers: pinHeader(pin) });
}

/** Backup tables as a PDF, with the optional Drive upload. Needs the superadmin PIN. */
export function exportBackupPdf(
  name: string,
  tables: string[],
  options: PdfExportOptions,
  pin: string,
): Promise<PdfExportResult> {
  return downloadPdf(backupExportPath(name, 'pdf'), options, { body: { tables }, headers: pinHeader(pin) });
}

export async function downloadBackupFile(name: string): Promise<void> {
  const token = getSession()?.token;
  const res = await fetch(`${API_BASE}/admin/settings/backup/download/${encodeURIComponent(name)}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    let message = `Download failed (${res.status}).`;
    try {
      const data = (await res.json()) as { message?: string };
      if (data?.message) message = data.message;
    } catch {
      // keep the status-based message
    }
    throw new ApiError(res.status, message);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const match = /filename="([^"]+)"/.exec(disposition);
  link.href = url;
  link.download = match?.[1] ?? name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
