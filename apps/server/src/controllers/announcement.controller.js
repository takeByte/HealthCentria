import { live } from '../realtime.js';
import { sendVersionConflict, versionedUpdate } from './mvcc.controller.js';
import mongoose from 'mongoose';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { Announcement } from '../models/announcement.model.js';
import { isNotificationEmailEnabled } from '../models/app-settings.model.js';
import { User } from '../models/user.model.js';
import { logActivity, snapshotChanges } from '../services/activity.js';
import { recordHeldByOther, releaseRecordLock } from '../services/record-locks.js';
import { announcementEmailText, sendEmail } from '../utils/email.js';
import { readEditOwner } from '../utils/edit-owner.js';
import { notifyRoles, prefAllows } from '../utils/notifications.js';

const CATEGORIES = ['schedule-change', 'vaccination-day', 'health-advisory', 'general'];

// Only files that came from UploadThing are accepted, so a client cannot attach
// an arbitrary (tracking or hotlinked) URL to a post.
const UPLOAD_HOSTS = [/^utfs\.io$/, /^[a-z0-9-]+\.ufs\.sh$/];
const imageInput = z.object({
  url: z
    .string()
    .url()
    .max(500)
    .refine((u) => {
      try {
        const x = new URL(u);
        return x.protocol === 'https:' && UPLOAD_HOSTS.some((re) => re.test(x.hostname));
      } catch {
        return false;
      }
    }, 'Image must be uploaded through the app.'),
  key: z.string().trim().max(200).optional().default(''),
  alt: z.string().trim().max(300).optional().default(''),
});

export const POPULATE = [
  { path: 'createdBy', select: 'fullName role' },
  { path: 'updatedBy', select: 'fullName' },
];

const announcementBody = z.object({
  title: z.string().trim().min(1, 'Title is required.').max(200),
  body: z.string().trim().min(1, 'Message is required.').max(5000),
  category: z.enum(CATEGORIES).optional().default('general'),
  images: z.array(imageInput).max(4, 'You can attach up to 4 images.').optional().default([]),
  pinned: z.boolean().optional().default(false),
  active: z.boolean().optional().default(true),
});

function requireDB(res) {
  if (mongoose.connection.readyState !== 1) {
    res.status(503).json({ success: false, message: 'Database is not connected. Try again later.' });
    return false;
  }
  return true;
}

/**
 * 423 while another tab holds the editor open. 409 stays reserved for a stale
 * version, so the UI can tell "wait for this person" from "reload".
 */
function recordLocked(res, label, holder) {
  return res.status(423).json({
    success: false,
    code: 'RECORD_LOCKED',
    message: `This ${label} is being edited by ${holder.heldBy}. Wait for them to save or cancel, then try again.`,
    heldBy: holder.heldBy,
    expiresAt: holder.expiresAt,
  });
}

export function present(a) {
  return {
    id: String(a._id),
    version: Number(a.version ?? 0),
    title: a.title,
    body: a.body,
    category: a.category,
    images: (a.images ?? []).map((i) => ({ url: i.url, alt: i.alt ?? '' })),
    pinned: a.pinned,
    publishedAt: a.publishedAt,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    authorName: a.createdBy && typeof a.createdBy === 'object' ? a.createdBy.fullName ?? '' : '',
    authorRole: a.createdBy && typeof a.createdBy === 'object' ? a.createdBy.role ?? '' : '',
    updatedByName:
      a.updatedBy && typeof a.updatedBy === 'object' ? a.updatedBy.fullName ?? '' : '',
  };
}

async function emailPatients(announcement) {
  // Per-post email to registered patients (spec §4.9). Fire-and-forget safe: never throws.
  // Skipped while notification emails are off; the post still shows in the app.
  if (!(await isNotificationEmailEnabled())) return;
  const patients = await User.find({ role: 'patient', active: true, deletedAt: null })
    .select('email emailPrefs')
    .lean();
  // Patients who switched announcement emails off in Settings are skipped.
  const recipients = patients.filter((p) => p.email && prefAllows(p.emailPrefs, 'announcements')).map((p) => p.email);
  if (recipients.length === 0) return;
  const subject = `HealthCentria: ${announcement.title}`;
  const text = announcementEmailText(announcement);
  // One message per patient so nobody sees anyone else's address. Small batches
  // keep a big list from opening hundreds of SMTP connections at once.
  const BATCH = 5;
  for (let i = 0; i < recipients.length; i += BATCH) {
    await Promise.all(recipients.slice(i, i + BATCH).map((to) => sendEmail(to, subject, text)));
  }
}

export const listAnnouncements = asyncHandler(async (req, res) => {
  if (!requireDB(res)) return;
  // Public feed: active only, pinned first, newest first.
  const items = await Announcement.find({ active: true })
    .sort({ pinned: -1, publishedAt: -1 })
    .populate(POPULATE)
    .lean();
  res.json({ success: true, announcements: items.map(present) });
});

export const createAnnouncement = asyncHandler(async (req, res) => {
  if (!requireDB(res)) return;
  const parsed = announcementBody.safeParse(req.body);
  if (!parsed.success) {
    return res
      .status(400)
      .json({ success: false, message: 'Validation failed.', errors: parsed.error.flatten().fieldErrors });
  }
  const item = await Announcement.create({ ...parsed.data, publishedAt: new Date(), createdBy: req.user.id });
  await logActivity({
    req,
    action: 'announcement.create',
    target: { type: 'announcement', id: item._id, label: item.title },
    changes: [
      ['title', '', item.title],
      ['category', '', item.category],
      ['pinned', '', item.pinned],
      ['active', '', item.active],
    ],
    detail: 'Announcement published to staff and patients.',
  });
  // In-app bell is awaited (must exist when patients reload); email stays background.
  await notifyRoles(['patient'], {
    type: 'new-announcement',
    title: item.title,
    body: 'New announcement from the health center.',
    link: 'patient-announcements',
    keyPrefix: `new-announcement:${item._id}`,
  }).catch(() => {});
  emailPatients(item.toObject()).catch(() => {});
  await item.populate(POPULATE);
  live.announcements(item._id, req);
  res.status(201).json({ success: true, announcement: present(item.toObject()) });
});

export const updateAnnouncement = asyncHandler(async (req, res) => {
  if (!requireDB(res)) return;
  const parsed = announcementBody.partial().safeParse(req.body);
  if (!parsed.success) {
    return res
      .status(400)
      .json({ success: false, message: 'Validation failed.', errors: parsed.error.flatten().fieldErrors });
  }
  // Copy of the "before" values, only used for the activity log. The real version check
  // is the atomic update below, not this read.
  const before = await Announcement.findById(req.params.id).lean();
  if (!before) return res.status(404).json({ success: false, message: 'Announcement not found.' });

  // Courtesy lock: refuse a save from a tab that never claimed the post while
  // somebody else is editing it. The version check below is still the guarantee.
  const holder = await recordHeldByOther({
    resource: 'announcements',
    resourceId: req.params.id,
    owner: readEditOwner(req),
  });
  if (holder) return recordLocked(res, 'announcement', holder);

  // MVCC: compare version + write + increment version in ONE atomic MongoDB operation.
  const result = await versionedUpdate({
    Model: Announcement,
    id: req.params.id,
    expectedVersion: req.expectedVersion, // set by the v2 requireVersion middleware
    changes: { ...parsed.data, updatedBy: req.user.id },
    populate: POPULATE,
  });
  if (result.status === 'not_found') {
    return res.status(404).json({ success: false, message: 'Announcement not found.' });
  }
  // Stale version: nothing was written. Send the latest data back so the client syncs to it.
  if (result.status === 'conflict') return sendVersionConflict(res, result.current, present, 'announcement');

  const item = result.doc;
  const tracked = ['title', 'body', 'category', 'pinned', 'active'];
  const imagesBefore = before.images?.length ?? 0;
  const imagesAfter = item.images?.length ?? 0;
  const imageChange = imagesBefore !== imagesAfter ? [['images', String(imagesBefore), String(imagesAfter)]] : [];
  await logActivity({
    req,
    action: 'announcement.update',
    target: { type: 'announcement', id: item._id, label: item.title },
    changes: [...snapshotChanges(before, item, tracked), ...imageChange],
    detail: `Announcement updated (v${result.previousVersion} -> v${item.version}): ${Object.keys(parsed.data).join(', ')}.`,
  });

  // The editor is done, so the next person can take the post.
  void releaseRecordLock({
    resource: 'announcements',
    resourceId: req.params.id,
    owner: readEditOwner(req),
  }).catch(() => {});

  live.announcements(item._id, req, { version: item.version });
  res.json({ success: true, announcement: present(item) });
});

export const deleteAnnouncement = asyncHandler(async (req, res) => {
  if (!requireDB(res)) return;
  const item = await Announcement.findByIdAndDelete(req.params.id);
  if (!item) return res.status(404).json({ success: false, message: 'Announcement not found.' });
  // The record is gone, so its lock must not outlive it (the TTL is only a backstop).
  void releaseRecordLock({ resource: 'announcements', resourceId: req.params.id }).catch(() => {});
  await logActivity({
    req,
    action: 'announcement.delete',
    target: { type: 'announcement', id: item._id, label: item.title },
    detail: 'Announcement removed from the feed.',
  });
  live.announcements(item._id, req);
  res.json({ success: true });
});
