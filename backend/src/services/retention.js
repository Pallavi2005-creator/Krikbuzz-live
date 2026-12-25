/**
 * The demo match never stops, so old games are deleted: about 35,000 balls a day would fill a free
 * database in weeks. The newest KEEP_GAMES games stay (200 is roughly a day and a half), which is
 * far more than any reconnecting fan needs. Runs when a game starts, on the bowling instance.
 */
export async function pruneOldGames(db, matchId, gameNo, keepGames) {
  if (gameNo <= keepGames) return 0;
  const { rowCount } = await db.query('DELETE FROM balls WHERE match_id = $1 AND game_no <= $2', [matchId, gameNo - keepGames]);
  await db.query('DELETE FROM predictions WHERE match_id = $1 AND game_no <= $2', [matchId, gameNo - keepGames]);
  await db.query('DELETE FROM innings_summaries WHERE match_id = $1 AND game_no <= $2', [matchId, gameNo - keepGames]);
  return rowCount;
}
