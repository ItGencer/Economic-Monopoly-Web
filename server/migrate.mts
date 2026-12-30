import { migrate } from './db/migrations.mts';
import { openDatabase } from './db/postgres.mts';

const pool = openDatabase();
try {
  const applied = await migrate(pool);
  console.log(
    applied.length
      ? `Застосовано міграції PostgreSQL — ${applied.join(', ')}`
      : 'Схема PostgreSQL актуальна.',
  );
} finally {
  await pool.end();
}
