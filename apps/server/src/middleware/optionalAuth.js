import mongoose from 'mongoose';
import { User } from '../models/user.model.js';
import { effectivePermissions } from '../utils/permissions.js';
import { verifySession } from '../utils/tokens.js';

/**
 * For public endpoints that answer everyone but say more to a signed-in caller
 * (the services catalog, the announcement feed). A valid token sets `req.user`;
 * a missing, expired or revoked one is simply treated as signed out, never refused.
 */
export async function optionalAuth(req, _res, next) {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  if (scheme !== 'Bearer' || !token || mongoose.connection.readyState !== 1) return next();
  try {
    const payload = verifySession(token);
    if (!mongoose.isValidObjectId(payload.sub)) return next();
    const user = await User.findById(payload.sub).select('role active tokenVersion permissions').lean();
    if (user?.active && (user.tokenVersion ?? 0) === Number(payload.ver ?? 0)) {
      req.user = { id: String(user._id), role: user.role, permissions: effectivePermissions(user) };
    }
  } catch {
    // Invalid or expired token: answered as signed out.
  }
  return next();
}
