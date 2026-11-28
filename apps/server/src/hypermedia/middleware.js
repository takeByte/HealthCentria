import { API_BASE } from './link.js';
import { buildLinks } from './registry.js';

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

/** "GET /appointments/:id/visit" for the matched route, or null when none matched. */
export function routeKey(req) {
  if (!req.route || !req.baseUrl.startsWith(API_BASE)) return null;
  const path = `${req.baseUrl.slice(API_BASE.length)}${req.route.path}`.replace(/\/+$/, '');
  return `${req.method} ${path || '/'}`;
}

/**
 * HATEOAS: adds `_links` to every JSON response — success and error alike — in
 * one place, so controllers stay about their own job. Links a controller sets
 * itself win over the defaults.
 */
export function hypermedia(req, res, next) {
  const send = res.json.bind(res);
  res.json = (body) => {
    if (!isPlainObject(body)) return send(body);
    let linked = body;
    try {
      linked = buildLinks({ req, res, body, key: routeKey(req) });
    } catch (error) {
      // A link bug must never turn a successful request into a failed one.
      console.error('Could not build links:', error instanceof Error ? error.message : 'unknown error');
    }
    return send(linked);
  };
  next();
}

/** UploadThing speaks its own protocol; its responses are passed through untouched. */
export function skipUploadThing(handler) {
  return (req, res, next) => (req.originalUrl.startsWith(`${API_BASE}/uploadthing`) ? next() : handler(req, res, next));
}
