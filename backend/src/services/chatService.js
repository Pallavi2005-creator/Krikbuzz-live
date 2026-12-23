/** Fan chat storage. */
const toApiMessage = (r) => ({
  id: Number(r.id),
  matchId: r.match_id,
  userId: r.user_id,
  name: r.name,
  text: r.text,
  createdAt: r.created_at.toISOString(),
});

export async function addChatMessage(db, { matchId, user, text }) {
  const { rows: [row] } = await db.query(
    'INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1, $2, $3) RETURNING *',
    [matchId, user.id, text],
  );
  return toApiMessage({ ...row, name: user.name });
}

/** The latest messages, oldest first (ready to append live ones). */
export async function getRecentChat(db, matchId, limit) {
  const { rows } = await db.query(
    `SELECT c.*, u.name FROM chat_messages c JOIN users u ON u.id = c.user_id
     WHERE c.match_id = $1 ORDER BY c.id DESC LIMIT $2`,
    [matchId, limit],
  );
  return rows.reverse().map(toApiMessage);
}
