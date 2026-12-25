/**
 * Bearer token middleware. The role always comes from the database, not from the token,
 * so a demoted or deleted user loses access immediately.
 */
import { HttpError } from '../errors.js';
import { findUserById, verifyToken } from '../services/authService.js';

export function requireAuth(db) {
  return async (req, _res, next) => {
    const header = req.get('authorization') || '';
    const [scheme, token] = header.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) throw new HttpError(401, 'Missing bearer token');
    const user = await findUserById(db, verifyToken(token));
    if (!user) throw new HttpError(401, 'Invalid or expired token');
    req.user = user;
    next();
  };
}

/** For public endpoints that treat known fans differently: a missing or bad token means anonymous. */
export function optionalAuth(db) {
  return async (req, _res, next) => {
    const [scheme, token] = (req.get('authorization') || '').split(' ');
    if (scheme.toLowerCase() === 'bearer' && token) {
      try {
        req.user = await findUserById(db, verifyToken(token));
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
      }
    }
    next();
  };
}

export function requireRole(...roles) {
  return (req, _res, next) => {
    if (!req.user) throw new HttpError(401, 'Missing bearer token');
    if (!roles.includes(req.user.role)) throw new HttpError(403, 'You do not have permission to do this');
    next();
  };
}
