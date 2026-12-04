import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Pool } from 'pg';
import { transaction } from './connection.js';

export async function migrate(pool: Pool) {
  const directory = resolve('db/migrations');
  const files = (await readdir(directory)).filter((file) => /^\d+_.*\.sql$/.test(file)).sort();
  await transaction(pool, async (client) => {
    // Serialize migration runners, including creation of the migration table.
    await client.query('SELECT pg_advisory_xact_lock(186403911)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY)');
    const applied = await client.query<{ version: string }>('SELECT version FROM schema_migrations');
    const versions = new Set(applied.rows.map((row) => row.version));
    for (const file of files) {
      if (versions.has(file)) continue;
      await client.query(await readFile(resolve(directory, file), 'utf8'));
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
    }
  });
}

export async function seed(pool: Pool) {
  const sql = await readFile(resolve('db/seed.sql'), 'utf8');
  await transaction(pool, async (client) => {
    await client.query(sql);
  });
}
