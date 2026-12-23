/** Loads :id into req.match, or answers 404. */
import { HttpError } from '../errors.js';
import { getMatchRow } from '../services/matchService.js';

export function loadMatch(db) {
  return async (req, _res, next) => {
    const match = await getMatchRow(db, req.params.id);
    if (!match) throw new HttpError(404, 'Match not found');
    req.match = match;
    next();
  };
}
