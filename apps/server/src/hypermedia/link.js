/** Every REST endpoint lives under this versioned base path. */
export const API_BASE = '/api/v1';

/**
 * One HATEOAS link. `href` and `method` say how to call the API; `screen` (when
 * present) names the screen a client should show for this step.
 */
export function link(method, path, extra = {}) {
  return { href: `${API_BASE}${path === '/' ? '' : path}`, method, ...extra };
}

/** A link that leaves this API (Google's consent page). */
export function externalLink(href) {
  return { href, method: 'GET', external: true };
}
