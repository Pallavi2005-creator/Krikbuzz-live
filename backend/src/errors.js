/** HTTP error type plus the Express 404 and error handlers (all errors are JSON: { "error": "..." }). */
import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(status, message, extra = undefined) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export function notFound(_req, res) {
  res.status(404).json({ error: 'Not found' });
}

export function errorHandler(logger) {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    if (err instanceof ZodError) {
      const first = err.issues[0];
      const where = first?.path?.length ? `${first.path.join('.')}: ` : '';
      return res.status(400).json({ error: `${where}${first?.message ?? 'Invalid request'}` });
    }
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message, ...(err.extra || {}) });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Request body must be valid JSON' });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request body is too large' });
    }
    (req.log || logger).error({ err }, 'unhandled error');
    return res.status(500).json({ error: 'Internal server error' });
  };
}
