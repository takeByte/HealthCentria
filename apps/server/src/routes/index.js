import { Router } from 'express';
import { activityRouter } from './activity.routes.js';
import { adminSettingsRouter } from './admin-settings.routes.js';
import { announcementRouter } from './announcement.routes.js';
import { appointmentRouter } from './appointment.routes.js';
import { notificationRouter } from './notification.routes.js';
import { patientRouter } from './patient.routes.js';
import { recordLockRouter } from './record-lock.routes.js';
import { reportRouter } from './report.routes.js';
import { staffRouter } from './staff.routes.js';
import { authRouter } from './auth.routes.js';
import { healthRouter } from './health.routes.js';
import { serviceRouter } from './service.routes.js';
import { settingsRouter } from './settings.routes.js';
import { approvalRouter } from './su-approval.routes.js';
import { assistantRouter } from './assistant.routes.js';
import { navigationRouter } from './navigation.routes.js';
import { getApiRoot } from '../controllers/navigation.controller.js';
import { syncRouter } from './sync.routes.js';

/** Everything here is served under /api/v1 (see app.js). */
export const apiRouter = Router();

// Entry point (GET /api/v1) and server-driven navigation.
apiRouter.get('/', getApiRoot);
apiRouter.use('/navigation', navigationRouter);
apiRouter.use('/auth', authRouter);
apiRouter.use('/sync', syncRouter);
apiRouter.use('/assistant', assistantRouter);
apiRouter.use('/activity', activityRouter);
// Record-level edit locks for the announcement and service editors.
apiRouter.use('/edit-locks', recordLockRouter);
apiRouter.use('/announcements', announcementRouter);
apiRouter.use('/notifications', notificationRouter);
apiRouter.use('/patients', patientRouter);
apiRouter.use('/reports', reportRouter);
apiRouter.use('/staff-accounts', staffRouter);
apiRouter.use('/services', serviceRouter);
apiRouter.use('/admin/settings', adminSettingsRouter);
apiRouter.use('/settings', settingsRouter);
apiRouter.use('/approvals', approvalRouter);
apiRouter.use('/appointments', appointmentRouter);
apiRouter.use('/health', healthRouter);
