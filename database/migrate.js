#!/usr/bin/env node
// Minimal forward-only SQL migration runner. Applies database/migrations/*.sql in order,
// recording each file in schema_migrations. Usage: node database/migrate.js [--database name]
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { env } from '../apps/api/src/config/env.js';
import { connectionOptions } from '../apps/api/src/config/db.js';

const here = path.dirname(fileURLToPath(import.meta.url));

export async function migrate({ database = env.DATABASE_NAME, log = console.log } = {}) {
  const conn = await mysql.createConnection(connectionOptions({ database, multipleStatements: true }));
  try {
    await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      filename VARCHAR(200) NOT NULL PRIMARY KEY,
      applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ) ENGINE=InnoDB`);
    const [rows] = await conn.query('SELECT filename FROM schema_migrations');
    const applied = new Set(rows.map((r) => r.filename));
    const files = (await fs.readdir(path.join(here, 'migrations'))).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = await fs.readFile(path.join(here, 'migrations', file), 'utf8');
      log(`[migrate] applying ${file} -> ${database}`);
      await conn.query(sql);
      await conn.query('INSERT INTO schema_migrations (filename) VALUES (?)', [file]);
    }
    log(`[migrate] ${database} is up to date (${files.length} migrations)`);
  } finally {
    await conn.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const idx = process.argv.indexOf('--database');
  const database = idx > -1 ? process.argv[idx + 1] : env.DATABASE_NAME;
  migrate({ database }).catch((err) => {
    console.error('[migrate] failed:', err.message);
    process.exit(1);
  });
}
