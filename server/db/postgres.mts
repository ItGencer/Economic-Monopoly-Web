import { Pool, type PoolClient } from 'pg';

export function databaseUrl(name: 'DATABASE_URL' | 'TEST_DATABASE_URL'): string {
  const value = process.env[name];
  if (!value || !/^postgres(ql)?:\/\//.test(value)) {
    throw new Error(`Задайте ${name} для підключення до PostgreSQL.`);
  }
  return value;
}

export function openDatabase(): Pool {
  const pool = new Pool({
    connectionString: databaseUrl('DATABASE_URL'),
    connectionTimeoutMillis: 5000,
  });
  pool.on('error', () => console.error('Перервано фонове з’єднання з PostgreSQL.'));
  return pool;
}

export async function transaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    // E05. Після очікування блокування наступний запит має бачити щойно записану дію.
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const value = await work(client);
    await client.query('COMMIT');
    return value;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
