# HealthCentria

Monorepo (pnpm workspaces):

- `apps/server` — Express + TypeScript REST API, MongoDB Atlas (Mongoose)
- `apps/web` — React + Vite + TanStack Router frontend

## Prerequisites

- Node.js >= 20
- pnpm >= 9 (`corepack enable`)
- A MongoDB Atlas connection string

## Setup

```bash
pnpm install
cp apps/server/.env.example apps/server/.env   # then fill in MONGODB_URI
cp apps/web/.env.example apps/web/.env          # optional, defaults to http://localhost:5000
```

## Develop

```bash
# both
pnpm dev

# individually
pnpm dev:server   # http://localhost:5000
pnpm dev:web      # http://localhost:5173
```

## API

Every endpoint is served under the versioned base path **`http://localhost:5000/api/v1`**.

- `GET /api/v1` is the entry point; every JSON response carries `_links` (HATEOAS) with
  the next steps (`href`, `method`, and `screen` when a step belongs to a screen).
- The server decides navigation: `GET /api/v1/navigation` returns the screens the caller
  may open, the menu and where to go otherwise. The web app maps screen names to pages
  in `apps/web/src/lib/navigation.ts`; a mobile or desktop client maps the same names.
- Nothing redirects (no 302). Google sign-in and Google Drive return the browser to the
  web app, which posts the code to the API. Add these **Authorized redirect URIs** in the
  Google Cloud console: `http://localhost:5173/auth/callback` (sign-in) and
  `http://localhost:5173/admin/google-drive/callback` (Drive).
- Edits (PATCH) must send the record's `version`; creates accept an `Idempotency-Key` header.
- File exports (CSV, PDF, ZIP) answer with the file itself; failures are JSON.

## CAPTCHA (reCAPTCHA v2)

Login and registration are protected by a server-verified reCAPTCHA v2 checkbox
plus per-account and per-IP rate limits.

1. Create a **reCAPTCHA v2 → "I'm not a robot" Checkbox** key pair at
   <https://www.google.com/recaptcha/admin>.
2. Add every hostname that serves the site (`localhost` for development and the
   production domain), otherwise the widget reports an invalid-domain error.
3. Put the **site key** in `apps/web/.env`:

   ```bash
   VITE_RECAPTCHA_SITE_KEY=...
   ```

4. Put the **secret key** in `apps/server/.env`:

   ```bash
   RECAPTCHA_SECRET_KEY=...
   ```

The token is verified with Google in `apps/server/src/middleware/verifyCaptcha.js`
before the controller runs; a frontend-only widget could be bypassed by calling
the API directly. In development a missing secret skips the check, while
production refuses unverified auth requests. Behind a reverse proxy also set
`TRUST_PROXY=1` so rate limiting sees real client IPs.

## Email delivery (SMTP)

Password reset codes and announcements are sent through SMTP. Configure it in
**Admin → Settings → Email delivery** (saved encrypted in MongoDB, applied
immediately) or with the `DEFAULT_SMTP_*` values in `apps/server/.env`; the database
settings win when both exist.

| Variable | Example |
| --- | --- |
| `DEFAULT_SMTP_HOST` | `smtp-relay.brevo.com` |
| `DEFAULT_SMTP_PORT` | `587` |
| `DEFAULT_SMTP_USER` | SMTP login |
| `DEFAULT_SMTP_PASS` | SMTP password or API key |
| `DEFAULT_MAIL_FROM` | `HealthCentria <clinic@your-domain.com>` |

Saving from the admin UI requires `SETTINGS_ENCRYPTION_KEY` (64 hex characters)
in `apps/server/.env`. Use **Send test email** to verify the connection; the
provider's error message is shown when it fails. Resend stays available as a
fallback when `RESEND_API_KEY` is set and SMTP is not configured.

## Email verification

Patients who self-register start with `emailVerified: false`. Right after the
account is created, registration shows a third step asking for the 6-digit code
before continuing to the dashboard (the patient can choose **Skip for now**).
Anyone who skips, or signs in later without verifying, sees a reminder banner in
the app. The code is only ever sent to the address already stored on the account,
so the public registration form cannot be used to mail arbitrary inboxes.
Verification is a reminder, not a gate: unverified patients keep full access.
Codes expire after 30 minutes and a resend is allowed once per minute.

## Concurrency control

Two staff editing the same record never silently overwrite each other. Saves send
the record's `version`, stale saves are refused with `409`, and the visit record
screen claims its Diagnosis, Prescription and Visit notes sections with a
10-minute lease so a second editor is told who is already working in each one.
Open screens also resync themselves when a record changes.

See [`docs/concurrency-control.md`](docs/concurrency-control.md) for the design.

## Demo data

Seed accounts, services, appointments/visit records, announcements and notifications
(shared across the admin, staff and patient views):

```bash
pnpm --filter @healthcentria/server seed:demo
```

The seed is idempotent — re-running it updates the demo records instead of
duplicating them, and it never resets an existing account's password. New demo
accounts created by the script use the password `Demo1234!`.

## Backups

Admins can schedule automatic data backups in **Admin → Backups**. The server
writes a gzipped JSON snapshot of every collection, keeps the number of files
the admin chooses, and deletes older ones after each successful run. Saving the
schedule, running a backup by hand and deleting a file all need the superadmin
PIN; listing and downloading only need an admin session.

Snapshots contain password hashes and encrypted integration secrets, so treat
the files as sensitive. They live on the API host's disk:

| Variable | Default | Purpose |
| --- | --- | --- |
| `BACKUP_DIR` | `apps/server/backups` | Where snapshots are written (relative paths resolve from the API's cwd). Point it at a persistent volume in production. |
| `BACKUP_TIMEZONE` | `Asia/Manila` | Timezone the schedule hours refer to. |

The API runs the schedule in-process (a check every minute, so it works without
a cron dependency). If the host restarts during the chosen hour, the run still
happens; `lastScheduledOn` prevents duplicates. For hosts that prefer an
external scheduler, the same snapshot can be written from a job:

```bash
pnpm --filter @healthcentria/server backup
```

## Build

```bash
pnpm build
```
