import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before } from 'node:test';
import { Pool } from 'pg';
import { migrate } from './db/migrations.mts';
import { databaseUrl } from './db/postgres.mts';

export const schema = 'emw_' + randomUUID().replaceAll('-', '');
function testPool() {
  return new Pool({
    connectionString: databaseUrl('TEST_DATABASE_URL'),
    onConnect: async (client) => {
      const { rows } = await client.query<{ name: string }>('SELECT current_database() AS name');
      assert.match(
        rows[0]!.name,
        /_test$/,
        'Потрібна окрема БД з назвою, що закінчується на _test',
      );
      await client.query(`SET search_path TO ${schema}`);
    },
  });
}
export const pool = testPool();

let created = false;
export let migrationRuns: string[][];
before(async () => {
  await pool.query(`CREATE SCHEMA ${schema}`);
  created = true;
  migrationRuns = await Promise.all([migrate(pool), migrate(pool)]);
});
after(async () => {
  // E05. Останній disconnect ще може записувати паузу. Дочекаємося завершення
  // транзакцій, щоб DROP SCHEMA не блокував одночасне оновлення партії.
  await pool.end();
  if (!created) return;
  const cleanup = testPool();
  try {
    await cleanup.query(`DROP SCHEMA ${schema} CASCADE`);
  } finally {
    await cleanup.end();
  }
});
