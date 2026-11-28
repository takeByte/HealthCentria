# Thunder Client requests for the API documentation

`healthcentria-api-v1.postman_collection.json` holds the requests behind Figures 1–118 of the
HealthCentria API documentation. Each request name starts with its figure number and ends with
the status code it should return.

## Setup

1. Install **Thunder Client** (publisher Ranga Vadhineni) from the VS Code Extensions view.
2. Thunder Client → **Collections** → menu → **Import** → choose this file (Postman format).
3. Thunder Client → **Env** → **New Environment** `HealthCentria Local`, add the variables
   below, and make it active.
4. Start the API (`pnpm dev:server`). If reCAPTCHA is switched on, log in and register will
   answer "Please complete the CAPTCHA." Switch it off in Admin → Settings while you take the
   screenshots, then switch it back on.

| Variable | Value |
| --- | --- |
| `baseUrl` | `http://localhost:5000/api/v1` |
| `host` | `http://localhost:5000` |
| `adminEmail`, `adminPassword` | An admin account |
| `patientEmail`, `patientPassword` | A new test patient (an inbox you can read, for Figure 15) |
| `superPin` | The superadmin PIN (`SU_PIN`) |
| `adminToken`, `patientToken` | Copied from the `token` of Fig 0 and Fig 3 |
| `serviceId`, `bookingDay` | Copied from Fig 41 and Fig 43 (a date at least 2 days away) |
| `appointmentId`, `appointmentId2`, `appointmentId3` | Copied from three bookings (Fig 21) |
| `patientId`, `patientVersion` | Copied from Fig 39a |
| `resetCode`, `verifyCode` | The 6-digit codes emailed by Fig 13 and Fig 67 |
| `patientPassword2` | A second password for Fig 63 (Fig 65 sets the first one back) |
| `appointmentVersion` | Copied from Fig 73 |
| `deletePatientId` | Copied from Fig 99a (a throwaway patient) |
| `newServiceId`, `serviceVersion` | Copied from Fig 101 |
| `announcementId`, `announcementVersion` | Copied from Fig 47 |
| `notificationId` | Copied from Fig 49 |
| `staffToken`, `staffId`, `staffVersion` | Copied from Fig 113a and Fig 113 |

Run the folders from top to bottom and keep the order inside each folder; the "Part 2"
folders (Figures 59–118) come after the first ones. Figures 7 and 57 need a real code from
Google: take those from the browser's network tab while signing in with Google and while
connecting Google Drive.

These requests write to the database the API is connected to. Use test accounts.
