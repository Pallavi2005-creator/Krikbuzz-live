/** Serves the built frontend from the API's own origin: hashed assets forever, the page itself never cached. */
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';

export function website(dir) {
  const index = path.join(dir, 'index.html');
  if (!fs.existsSync(index)) return null;
  const router = express.Router();
  router.use(express.static(dir, {
    index: false,
    setHeaders(res, file) {
      const hashed = path.relative(dir, file).startsWith(`assets${path.sep}`);
      res.set('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  }));
  // Client-side routes such as /match/demo. Missing files (anything with an extension) stay 404.
  router.get(/^[^.]*$/, (_req, res) => res.set('Cache-Control', 'no-cache').sendFile(index));
  return router;
}
