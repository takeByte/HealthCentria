export function notFound(_req, res) {
  res.status(404).json({ success: false, message: 'Route not found. The API lives under /api/v1.' });
}
