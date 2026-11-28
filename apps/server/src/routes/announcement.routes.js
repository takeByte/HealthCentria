import { Router } from 'express';
import {
  createAnnouncement,
  deleteAnnouncement,
  listAnnouncements,
  updateAnnouncement,
} from '../controllers/announcement.controller.js';
import { requireAuth, requirePermission, requireRole } from '../middleware/requireAuth.js';
import { optionalAuth } from '../middleware/optionalAuth.js';
import { idempotent, requireVersion } from '../middleware/concurrency.js';

export const announcementRouter = Router();

// Public feed — no login needed. A signed-in caller's token only adds the
// edit links their permissions allow.
announcementRouter.get('/', optionalAuth, listAnnouncements);

// Any staff with the capability can post, edit and delete.
announcementRouter.post(
  '/',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('announcements.manage'),
  idempotent,
  createAnnouncement,
);
announcementRouter.patch(
  '/:id',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('announcements.manage'),
  requireVersion,
  updateAnnouncement,
);
announcementRouter.delete(
  '/:id',
  requireAuth,
  requireRole('staff', 'admin'),
  requirePermission('announcements.manage'),
  deleteAnnouncement,
);
