import { createFileRoute } from '@tanstack/react-router';

// Access to the /admin screens is decided by the API (see routes/__root.tsx).
export const Route = createFileRoute('/admin')({});
