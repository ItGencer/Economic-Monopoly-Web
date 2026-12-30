import { readdir, readFile } from 'node:fs/promises';
import type { Pool } from 'pg';
import { transaction } from './postgres.mts';

const directory = new URL('./migrations/', import.meta.url);

export async function migrate(pool: Pool): Promise<string[]> {
  const files = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  return transaction(pool, async (client) => {
    // Два одночасні запуски мають прочитати журнал по черзі ще до першого CREATE TABLE.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('emw.schema_migrations'))");
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const { rows } = await client.query<{ name: string }>(
      'SELECT name FROM schema_migrations ORDER BY name',
    );
    if (rows.some(({ name }, index) => files[index] !== name)) {
      throw new Error('Порядок файлів міграцій не збігається з журналом БД.');
    }
    const pending = files.slice(rows.length);
    for (const file of pending) {
      await client.query(await readFile(new URL(file, directory), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
    }
    return pending;
  });
}
