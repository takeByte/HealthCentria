import mongoose from 'mongoose';
import { asyncHandler } from '../middleware/asyncHandler.js';
import { User } from '../models/user.model.js';
import { buildNavigation } from '../navigation/navigation.js';
import { presentUser } from '../utils/present-user.js';
import { verifySession } from '../utils/tokens.js';

/**
 * GET /api/v1 — the entry point. A client only needs to know this address; the
 * links in the response lead everywhere else.
 */
export function getApiRoot(_req, res) {
  res.json({ success: true, message: 'HealthCentria API', version: 'v1' });
}

function guest(res) {
  return res.json({ success: true, sessionValid: false, navigation: buildNavigation(null) });
}

/**
 * GET /api/v1/navigation — BUSINESS LOGIC: which screens this caller may open,
 * where to send them otherwise, and their menu. The token is optional: without
 * a valid one the answer is the signed-out navigation.
 */
export const getNavigation = asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  if (scheme !== 'Bearer' || !token) return guest(res);

  let payload;
  try {
    payload = verifySession(token);
  } catch {
    return guest(res);
  }
  if (!mongoose.isValidObjectId(payload.sub)) return guest(res);

  // Never answer "signed out" just because the database is away.
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({ success: false, message: 'Database is not connected. Try again later.' });
  }

  const user = await User.findById(payload.sub).lean();
  if (!user || !user.active || (user.tokenVersion ?? 0) !== Number(payload.ver ?? 0)) return guest(res);

  const account = presentUser(user);
  res.json({ success: true, sessionValid: true, user: account, navigation: buildNavigation(account) });
});
