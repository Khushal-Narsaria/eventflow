import { pool } from '../config/db.js';
import { badRequest } from '../middleware/errors.js';

/** Runs a parameterized query on the given transaction connection (or the pool). */
export async function query(conn, sql, params = []) {
  const [rows] = await (conn || pool).execute(sql, params);
  return rows;
}

export async function one(conn, sql, params = []) {
  const rows = await query(conn, sql, params);
  return rows[0] || null;
}

export function encodeCursor(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

export function decodeCursor(cursor) {
  if (!cursor) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof value !== 'object' || value === null) throw new Error('bad cursor');
    return value;
  } catch {
    throw badRequest('INVALID_CURSOR', 'Invalid pagination cursor');
  }
}

/** Escapes LIKE wildcards in user search input. */
export const likeTerm = (s) => `%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

/** mysql2 execute() needs LIMIT as a string-safe integer literal. */
export const limitSql = (n) => String(Math.max(1, Math.min(200, Number(n) | 0)));
