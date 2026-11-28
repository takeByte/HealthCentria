import { Router } from 'express';
import { bookAppointment, cancelAppointment, myAppointments } from '../controllers/appointment.controller.js';
import {
  calendarLink,
  completeAppointment,
  confirmAppointment,
  declineAppointment,
  lookupPatient,
  queueAppointments,
  updateAppointmentRecord,
  walkInAppointment,
} from '../controllers/staff-appointment.controller.js';
import { getVisitContext } from '../controllers/patient.controller.js';
import {
  claimVisitLocks,
  listVisitLocks,
  releaseVisitLocksHandler,
} from '../controllers/visit-lock.controller.js';
import { requireAuth, requirePermission, requireRole } from '../middleware/requireAuth.js';
import { idempotent, requireVersion } from '../middleware/concurrency.js';
import { bookingLimiter } from '../middleware/rateLimit.js';
import { requireCompleteProfile } from '../middleware/requireCompleteProfile.js';

export const appointmentRouter = Router();

// Patients book and manage their own requests. Booking is the only patient
// action gated by profile completion; viewing and cancelling stay available.
appointmentRouter.post('/', requireAuth, requireRole('patient'), bookingLimiter, requireCompleteProfile, idempotent, bookAppointment);
appointmentRouter.get('/mine', requireAuth, requireRole('patient'), myAppointments);
appointmentRouter.patch('/:id/cancel', requireAuth, requireRole('patient'), cancelAppointment);

// Staff/admin triage queue. Each action is gated by the capability an admin
// assigned on Staff Accounts; admins always pass.
appointmentRouter.get(
  '/',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('appointments.manage'),
  queueAppointments,
);
// Context for the "complete visit" page: appointment + patient chart.
appointmentRouter.get(
  '/:id/visit',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('appointments.manage'),
  getVisitContext,
);
// Dashboard "Open in Google Calendar" link: any staff/admin (no patient data).
appointmentRouter.get('/calendar-link', requireAuth, requireRole('staff', 'admin'), calendarLink);
appointmentRouter.get(
  '/lookup-patient',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('appointments.manage', 'walkin.manage'),
  lookupPatient,
);
appointmentRouter.post(
  '/walk-in',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('walkin.manage'),
  idempotent,
  walkInAppointment,
);
appointmentRouter.patch(
  '/:id/confirm',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('appointments.manage'),
  confirmAppointment,
);
appointmentRouter.patch(
  '/:id/decline',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('appointments.manage'),
  declineAppointment,
);
appointmentRouter.patch(
  '/:id/complete',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('appointments.manage'),
  completeAppointment,
);
// Post-visit corrections: reachable from the appointments queue (appointment
// permission) or the patient chart (patient permission).
appointmentRouter.patch(
  '/:id/record',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('appointments.manage', 'patients.manage'),
  requireVersion,
  updateAppointmentRecord,
);
// Pessimistic section locks for the visit record screen. The screen claims all
// three sections when it opens, so another tab can see who is editing each one.
appointmentRouter.get(
  '/:id/record/locks',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('appointments.manage', 'patients.manage'),
  listVisitLocks,
);
appointmentRouter.post(
  '/:id/record/locks/acquire',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('appointments.manage', 'patients.manage'),
  claimVisitLocks,
);
appointmentRouter.post(
  '/:id/record/locks/release',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('appointments.manage', 'patients.manage'),
  releaseVisitLocksHandler,
);
