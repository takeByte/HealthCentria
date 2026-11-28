/** Host of the API. */
export const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:5000';

/** Versioned base path: every REST call goes to <host>/api/v1/<endpoint>. */
export const API_BASE = `${API_URL}/api/v1`;
