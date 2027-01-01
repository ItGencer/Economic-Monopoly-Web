import type { Pool, PoolClient } from 'pg';
import { transaction } from './postgres.mts';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type Data = Record<string, Json>;

interface Action {
  gameId: string;
  actionId: string;
  actorId: string;
  expectedVersion: number;
}

interface Snapshot {
  version: number;
  state: Data;
}

interface Receipt {
  version: number;
  result: Data;
}

type Outcome =
  | ({ status: 'applied' | 'replayed' } & Receipt)
  | ({ status: 'stale' } & Snapshot)
  | { status: 'unavailable' }
  | { status: 'closed' };

// E05. Внутрішній API після перевірки доступу. У стані можуть бути приховані ставки.
export function applyAction(
  pool: Pool,
  action: Action,
  decide: (
    state: Data,
    client: PoolClient,
  ) => Promise<{ state: Data; result: Data } | { deleted: true }>,
  authorize?: (client: PoolClient) => Promise<boolean>,
): Promise<Outcome> {
  const { gameId, actionId, actorId, expectedVersion } = action;
  return transaction<Outcome>(pool, async (client) => {
    // E05. Серіалізуємо рішення в одній партії до кидків, виплат і перевірки повтору.
    const {
      rows: [current],
    } = await client.query<Snapshot>(
      'SELECT version, state FROM game_versions WHERE game_id = $1 FOR UPDATE',
      [gameId],
    );
    // E05. За час очікування блокування учасник міг втратити доступ навіть до повтору.
    if (!current || (authorize && !(await authorize(client)))) return { status: 'unavailable' };

    const {
      rows: [previous],
    } = await client.query<Receipt & { actor_id: string }>(
      'SELECT actor_id, version, result FROM game_actions WHERE game_id = $1 AND action_id = $2',
      [gameId, actionId],
    );
    if (previous) {
      if (previous.actor_id !== actorId) return { status: 'unavailable' };
      return { status: 'replayed', version: previous.version, result: previous.result };
    }
    if (current.version !== expectedVersion) return { status: 'stale', ...current };

    const decision = await decide(current.state, client);
    // E03. Видалення до старту прибирає також версію та журнал цієї кімнати.
    if ('deleted' in decision) return { status: 'closed' };
    return recordAction(client, action, decision);
  });
}

export async function recordAction(
  client: PoolClient,
  action: Action,
  decision: { state: Data; result: Data },
): Promise<Outcome> {
  const { gameId, actionId, actorId, expectedVersion } = action;
  const { state, result } = decision;
  const update = await client.query(
    `UPDATE game_versions SET state = $3, version = version + 1, updated_at = clock_timestamp()
       WHERE game_id = $1 AND version = $2`,
    [gameId, expectedVersion, state],
  );
  if (update.rowCount !== 1) throw new Error('Версія партії змінилася під час запису.');
  const version = expectedVersion + 1;
  await client.query(
    `INSERT INTO game_actions (game_id, action_id, actor_id, version, result)
       VALUES ($1, $2, $3, $4, $5)`,
    [gameId, actionId, actorId, version, result],
  );
  return { status: 'applied', version, result };
}
