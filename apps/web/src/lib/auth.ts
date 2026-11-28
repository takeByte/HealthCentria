import { API_BASE } from './config';
import { rememberNavigation, type ApiLinks, type Navigation } from './navigation';

const SESSION_KEY = 'healthcentria.session';

export const PASSWORD_ERROR_MESSAGE =
  'Password must be at least 8 characters and include at least two of: letters, numbers, special characters.';

export type Role = 'patient' | 'staff' | 'admin';

export interface AuthSession {
  email: string;
  role: Role;
  name?: string;
  authProvider?: 'local' | 'google';
  /** False only for patients who still need to fill in their profile. */
  profileCompleted?: boolean;
  /** False for self-registered patients who have not confirmed their email yet. */
  emailVerified?: boolean;
  avatarUrl?: string;
  /** Staff capabilities granted by an admin. Absent on legacy sessions. */
  permissions?: string[];
  createdAt: string;
  /** JWT from the API. */
  token?: string;
  /** Where this account may go and its menu, as decided by the API. */
  navigation?: Navigation;
}

/** The account shape the API returns. */
export interface ApiUser {
  email: string;
  role: Role;
  name?: string;
  authProvider?: 'local' | 'google';
  profileCompleted?: boolean;
  emailVerified?: boolean;
  avatarUrl?: string;
  permissions?: string[];
}

/** A successful sign-in: the saved session and the API's next-step links. */
export interface SignIn {
  session: AuthSession;
  links: ApiLinks;
}

const UNREACHABLE = 'We could not reach the server. Check that it is running, then try again.';

export function sessionFieldsFrom(user: ApiUser) {
  return {
    email: user.email,
    role: user.role,
    name: user.name,
    authProvider: user.authProvider,
    profileCompleted: user.profileCompleted,
    emailVerified: user.emailVerified,
    avatarUrl: user.avatarUrl,
    permissions: user.permissions,
  };
}

/** Save the account and the navigation the API returned with it. */
export function applyAccount(user: ApiUser, navigation: Navigation): void {
  const current = getSession();
  if (!current) return;
  setSession({ ...current, ...sessionFieldsFrom(user), navigation });
  rememberNavigation(navigation);
}

export interface RegisterData {
  fullName: string;
  birthdate: string;
  sex: string;
  address: string;
  householdNumber: string;
  contactNumber: string;
  philHealthNumber: string;
  emergencyName: string;
  emergencyNumber: string;
  email: string;
  password: string;
  confirmPassword: string;
  consent: boolean;
  /** reCAPTCHA v2 token from the widget; verified server-side. */
  captchaToken: string;
}

export class DuplicateEmailError extends Error {
  constructor() {
    super('DUPLICATE_EMAIL');
    this.name = 'DuplicateEmailError';
  }
}

/**
 * A failure the API described in words (CAPTCHA rejected, rate limited, service
 * unavailable). The UI shows this message as-is instead of the generic
 * "invalid credentials" text.
 */
export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

function apiMessage(data: unknown): string {
  if (data && typeof data === 'object') {
    const message = (data as { message?: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message;
  }
  return '';
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

// Mirrors the server's password rule for instant feedback. BUSINESS LOGIC: the API enforces it.
export function isValidPassword(password: string): boolean {
  if ([...password].length < 8) return false;
  const types = [
    /\p{L}/u.test(password),
    /\p{N}/u.test(password),
    /[^\p{L}\p{N}]/u.test(password),
  ];
  return types.filter(Boolean).length >= 2;
}

export function getSession(): AuthSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? (JSON.parse(raw) as AuthSession) : null;
  } catch {
    return null;
  }
}

export function setSession(session: AuthSession): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession(): void {
  localStorage.removeItem(SESSION_KEY);
}

/** Mirrors apiFetch's 503 retry: the API rejects before doing any work. */
const DB_UNAVAILABLE_RETRY_MS = 1500;

async function postJson(path: string, body: unknown): Promise<{ status: number; data: unknown }> {
  const send = () =>
    fetch(`${API_BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  let res: Response;
  try {
    res = await send();
    if (res.status === 503) {
      await new Promise((resolve) => setTimeout(resolve, DB_UNAVAILABLE_RETRY_MS));
      res = await send();
    }
  } catch {
    throw new AuthError(UNREACHABLE);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { status: res.status, data };
}

/** Turn a sign-in response into a saved session. */
function startSession(data: unknown): SignIn {
  const body = (data ?? {}) as {
    token?: string;
    user?: ApiUser;
    navigation?: Navigation;
    _links?: ApiLinks;
  };
  if (!body.token || !body.user || !body.navigation) throw new AuthError(UNREACHABLE);
  const session: AuthSession = {
    ...sessionFieldsFrom(body.user),
    token: body.token,
    navigation: body.navigation,
    createdAt: new Date().toISOString(),
  };
  setSession(session);
  rememberNavigation(body.navigation);
  return { session, links: body._links ?? {} };
}

export async function login(input: {
  email: string;
  password: string;
  captchaToken?: string;
}): Promise<SignIn> {
  const { status, data } = await postJson('/auth/login', {
    email: input.email.trim(),
    password: input.password,
    ...(input.captchaToken ? { captchaToken: input.captchaToken } : {}),
  });
  if (status === 200) return startSession(data);
  // 401 keeps the API's generic wording (plus the tries left); 400, 429 and 503
  // explain themselves too.
  throw new AuthError(apiMessage(data) || 'Sign-in failed. Try again.');
}

export async function registerPatient(data: RegisterData): Promise<SignIn> {
  const { status, data: resData } = await postJson('/auth/register', {
    fullName: data.fullName.trim(),
    birthdate: data.birthdate,
    sex: data.sex,
    address: data.address.trim(),
    householdNumber: data.householdNumber.trim(),
    contactNumber: data.contactNumber.trim(),
    philHealthNumber: data.philHealthNumber.trim() || undefined,
    emergencyName: data.emergencyName.trim(),
    emergencyNumber: data.emergencyNumber.trim(),
    email: data.email.trim(),
    password: data.password,
    consent: data.consent,
    ...(data.captchaToken ? { captchaToken: data.captchaToken } : {}),
  });
  if (status === 201) return startSession(resData);
  if (status === 409) throw new DuplicateEmailError();
  throw new AuthError(firstFieldError(resData) || apiMessage(resData) || 'Registration failed. Try again.');
}

/**
 * Start Google sign-in: the API answers with an `authorize` link and this app
 * opens it. The caller passes the client ID fetched from /auth/google/config so
 * the flow always uses the credentials that are active right now.
 */
export async function startGoogleLogin(clientId?: string): Promise<void> {
  const query = clientId ? `?client_id=${encodeURIComponent(clientId)}` : '';
  const res = await fetch(`${API_BASE}/auth/google${query}`, { cache: 'no-store' });
  const data = (await res.json().catch(() => null)) as { _links?: ApiLinks } | null;
  const authorize = data?._links?.authorize?.href;
  if (!res.ok || !authorize) throw new AuthError(apiMessage(data) || 'Google sign-in is not available right now.');
  window.location.assign(authorize);
}

/** Finish Google sign-in: hand the values Google returned to the API. */
export async function completeGoogleLogin(input: {
  code: string | null;
  state: string | null;
  error: string | null;
}): Promise<SignIn> {
  const { status, data } = await postJson('/auth/google/callback', {
    ...(input.code ? { code: input.code } : {}),
    ...(input.state ? { state: input.state } : {}),
    ...(input.error ? { error: input.error } : {}),
  });
  if (status === 200) return startSession(data);
  throw new AuthError(apiMessage(data) || 'Sign-in failed. Please try again.');
}

/** First field error the API described, so the form can point at the input. */
function firstFieldError(data: unknown): string {
  const errors = (data as { errors?: Record<string, string[]> } | null)?.errors;
  if (!errors) return '';
  for (const list of Object.values(errors)) {
    const message = Array.isArray(list) ? list.find((m) => typeof m === 'string' && m.trim()) : '';
    if (message) return message;
  }
  return '';
}

/**
 * Step 1 of a patient password reset — ask the API to email a 6-digit code.
 * The response is deliberately generic, so it does not reveal whether the
 * address is registered.
 */
export async function requestPasswordReset(input: {
  email: string;
  captchaToken?: string;
}): Promise<{ message: string; resendAfter: number }> {
  const { status, data } = await postJson('/auth/password/forgot', {
    email: input.email.trim(),
    ...(input.captchaToken ? { captchaToken: input.captchaToken } : {}),
  });
  const body = (data ?? {}) as { message?: string; resendAfter?: number };
  if (status === 200) {
    return {
      message: body.message || 'If that email belongs to a patient account, we sent a 6-digit code.',
      resendAfter: typeof body.resendAfter === 'number' ? body.resendAfter : 60,
    };
  }
  throw new AuthError(apiMessage(data) || 'Could not send the code. Try again.');
}

/** Step 2 — submit the emailed code together with the new password. */
export async function resetPasswordWithCode(input: {
  email: string;
  code: string;
  password: string;
}): Promise<string> {
  const { status, data } = await postJson('/auth/password/reset', {
    email: input.email.trim(),
    code: input.code.trim(),
    password: input.password,
  });
  if (status === 200) return apiMessage(data) || 'Your password has been reset.';
  throw new AuthError(
    firstFieldError(data) || apiMessage(data) || 'Could not reset your password. Try again.',
  );
}

/**
 * Change the signed-in account's password. The API returns a fresh token so
 * this device stays signed in while every other session is revoked.
 */
export async function changePassword(input: {
  currentPassword?: string;
  newPassword: string;
}): Promise<AuthSession> {
  const session = getSession();
  if (!session?.token) throw new AuthError('You need to be signed in to change your password.');

  const res = await fetch(`${API_BASE}/auth/password`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.token}`,
    },
    body: JSON.stringify({
      currentPassword: input.currentPassword ?? '',
      newPassword: input.newPassword,
    }),
  });
  const data = await res.json().catch(() => null);
  if (res.ok) {
    const token = (data as { token?: string } | null)?.token || session.token;
    const next: AuthSession = { ...session, token };
    setSession(next);
    return next;
  }
  throw new AuthError(firstFieldError(data) || apiMessage(data) || 'Could not update your password.');
}

/**
 * Ask the API to email a 6-digit verification code to the signed-in account's
 * own address. Never targets an arbitrary address, so the public registration
 * form cannot be used to mail strangers.
 */
export async function requestEmailVerification(): Promise<{ message: string; resendAfter: number }> {
  const session = getSession();
  if (!session?.token) throw new AuthError('You need to be signed in to verify your email.');

  const res = await fetch(`${API_BASE}/auth/email/verify/request`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.token}`,
    },
  });
  const data = await res.json().catch(() => null);
  const body = (data ?? {}) as { message?: string; resendAfter?: number; alreadyVerified?: boolean };

  if (res.ok) {
    return {
      message: body.message || 'We sent a 6-digit code to your email.',
      resendAfter: typeof body.resendAfter === 'number' ? body.resendAfter : 60,
    };
  }
  throw new AuthError(firstFieldError(data) || apiMessage(data) || 'Could not send the code. Try again.');
}

/** Submit the emailed code and mark this session's email as verified. */
export async function confirmEmailVerification(code: string): Promise<AuthSession> {
  const session = getSession();
  if (!session?.token) throw new AuthError('You need to be signed in to verify your email.');

  const res = await fetch(`${API_BASE}/auth/email/verify/confirm`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.token}`,
    },
    body: JSON.stringify({ code }),
  });
  const data = await res.json().catch(() => null);

  if (res.ok) {
    const next: AuthSession = { ...session, emailVerified: true };
    setSession(next);
    return next;
  }
  throw new AuthError(
    firstFieldError(data) || apiMessage(data) || 'That code is not valid. Try again.',
  );
}
