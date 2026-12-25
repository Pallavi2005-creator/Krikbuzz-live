/**
 * Lets a website on another origin (for example on Vercel) call the API. CORS_ORIGINS is a list of
 * exact origins; one "*" inside a host is allowed, e.g. https://my-app-*.vercel.app for previews.
 * Not needed when this service serves the website itself. Tokens go in a header, never in cookies.
 */
export function cors(origins) {
  const patterns = origins.map((o) => new RegExp(`^${o.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[a-z0-9-]+')}$`, 'i'));
  return (req, res, next) => {
    const origin = req.get('origin');
    res.vary('Origin');
    if (origin && patterns.some((p) => p.test(origin))) {
      res.set({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Expose-Headers': 'Retry-After' });
      if (req.method === 'OPTIONS' && req.get('access-control-request-method')) {
        res.set({ 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Max-Age': '86400' });
        res.status(204).end();
        return;
      }
    }
    next();
  };
}
