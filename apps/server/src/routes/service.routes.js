import { Router } from 'express';
import { createService, listServices, updateService, validDates } from '../controllers/service.controller.js';
import { requireAuth, requirePermission, requireRole } from '../middleware/requireAuth.js';
import { optionalAuth } from '../middleware/optionalAuth.js';
import { requireVersion } from '../middleware/concurrency.js';

export const serviceRouter = Router();

// Public catalog (inactive hidden unless a staff/admin token is sent).
serviceRouter.get('/', optionalAuth, listServices);
serviceRouter.get('/:id/valid-dates', validDates);

// Staff/admin management.
serviceRouter.post(
  '/',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('services.manage'),
  createService,
);
serviceRouter.patch(
  '/:id',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('services.manage'),
  requireVersion,
  updateService,
);
