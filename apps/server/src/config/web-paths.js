/**
 * The only web-app addresses the API knows about. A browser address is needed
 * in exactly two cases: a link inside an email, and the page Google sends the
 * browser back to. Everywhere else the API names a *screen* (navigation/screens.js)
 * and each client (web, mobile, desktop) decides what that screen looks like.
 */
export const WEB_PATHS = {
  'google-sign-in-return': '/auth/callback',
  'drive-connect-return': '/admin/google-drive/callback',
  'approve-change': '/approve/:token',
  'forgot-password': '/forgot-password',
};

export function buildWebUrl(clientUrl, screen, params = {}) {
  const path = Object.entries(params).reduce(
    (result, [key, value]) => result.replace(`:${key}`, encodeURIComponent(value)),
    WEB_PATHS[screen],
  );
  return `${String(clientUrl).replace(/\/+$/, '')}${path}`;
}
