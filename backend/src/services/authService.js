/** Sign-up, login and JWT handling. Passwords are bcrypt-hashed; new accounts are always fans. */
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { HttpError } from '../errors.js';

const USER_COLUMNS = 'id, email, name, role, created_at';
// Compared against when the email is unknown, so both failure paths take similar time.
const DUMMY_HASH = bcrypt.hashSync('krikbuzz-timing-equaliser', 10);

export function toApiUser(u) {
  return { id: u.id, email: u.email, name: u.name, role: u.role };
}

export function signToken(user) {
  return jwt.sign({ sub: user.id, role: user.role }, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: config.jwtExpiresIn,
  });
}

/** Returns the user id from a valid token, or throws 401. */
export function verifyToken(token) {
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    if (typeof payload.sub !== 'string') throw new Error('no subject');
    return payload.sub;
  } catch {
    throw new HttpError(401, 'Invalid or expired token');
  }
}

export async function signup(db, { email, password, name }) {
  const passwordHash = await bcrypt.hash(password, config.bcryptRounds);
  try {
    const { rows: [user] } = await db.query(
      `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, 'fan') RETURNING ${USER_COLUMNS}`,
      [email, passwordHash, name],
    );
    return user;
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, 'An account with this email already exists');
    throw err;
  }
}

export async function login(db, { email, password }) {
  const { rows: [user] } = await db.query(
    `SELECT ${USER_COLUMNS}, password_hash FROM users WHERE email = $1`,
    [email],
  );
  const ok = await bcrypt.compare(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, 'Incorrect email or password');
  return user;
}

export async function findUserById(db, id) {
  const { rows } = await db.query(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [id]);
  return rows[0] || null;
}

/** Creates or promotes the admin account (seed script only, never reachable from the API). */
export async function upsertAdmin(db, { email, password, name = 'Admin' }) {
  const passwordHash = await bcrypt.hash(password, config.bcryptRounds);
  const { rows: [user] } = await db.query(
    `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, 'admin')
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, name = EXCLUDED.name, role = 'admin'
     RETURNING ${USER_COLUMNS}`,
    [email.trim().toLowerCase(), passwordHash, name],
  );
  return user;
}
