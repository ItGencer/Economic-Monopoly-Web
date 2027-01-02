import { randomInt, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { EntryReply, EntryRequest, GameEntry, GameLink } from '../src/contracts/game-entry.ts';
import { transaction } from './db/postgres.mts';
import { report } from './history.mts';

const active =
  "g.status IN ('waiting','active','paused') AND p.eliminated_at IS NULL AND r.outcome IS NULL";
const participation = `FROM game_participants p JOIN games g ON g.id=p.game_id
 LEFT JOIN game_results r ON r.game_id=p.game_id AND r.participant_id=p.id`;
const fields = "g.id, g.code, g.code || '-' || g.creator_slug AS session";
const recent = 'ORDER BY COALESCE(p.last_visited_at,p.joined_at) DESC, g.id';

export async function listGames(pool: Pool, profile: string): Promise<GameLink[]> {
  const { rows } = await pool.query<GameLink>(
    `SELECT ${fields} ${participation}
 WHERE p.profile_id=$1 AND ${active} ${recent}`,
    [profile],
  );
  return rows;
}

// F03. Для загального входу враховуємо також останню партію із записаним результатом.
export async function resolveEntry(pool: Pool, profile: string, session?: string) {
  const { rows } = await pool.query<GameEntry>(
    `SELECT ${fields},r.outcome,r.reason,
      (SELECT state->'finish'->>'reason' FROM game_versions WHERE game_id=g.id) AS summary ${participation}
 WHERE p.profile_id=$1 AND ((${active}) OR r.outcome IS NOT NULL)
 AND ($2::text IS NULL OR g.code || '-' || g.creator_slug = $2)
 ${recent} LIMIT 1`,
    [profile, session ?? null],
  );
  const entry = rows[0];
  if (entry && !entry.reason) delete entry.reason;
  if (entry && !entry.summary) delete entry.summary;
  if (entry?.outcome) {
    const final = await report(pool, profile, entry.id);
    if (final) entry.report = final;
  }
  return entry ?? null;
}

export function parseEntry(body: unknown): EntryRequest | null {
  if (
    !body ||
    typeof body !== 'object' ||
    !('actionId' in body) ||
    typeof body.actionId !== 'string' ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(body.actionId) ||
    !('mode' in body)
  )
    return null;
  const { actionId, mode } = body;
  if (mode === 'create' && 'level' in body) {
    const { level } = body;
    if (level === 'low' || level === 'medium' || level === 'high') return { actionId, mode, level };
  }
  if (
    mode === 'join' &&
    'code' in body &&
    typeof body.code === 'string' &&
    /^#?[0-9]{6}$/.test(body.code)
  ) {
    return { actionId, mode, code: body.code.replace(/^#/, '') };
  }
  return null;
}

async function atLimit(client: PoolClient, profile: string) {
  const result = await client.query(
    `SELECT 1 ${participation} WHERE p.profile_id=$1 AND ${active} LIMIT 3`,
    [profile],
  );
  return result.rows.length === 3;
}

async function create(
  client: PoolClient,
  profile: string,
  nickname: string,
  intent: Extract<EntryRequest, { mode: 'create' }>,
): Promise<EntryReply> {
  const previous = await client.query<GameLink>(
    `SELECT ${fields} FROM games g WHERE created_by=$1 AND creation_id=$2`,
    [profile, intent.actionId],
  );
  if (previous.rows[0]) return { status: 'open', session: previous.rows[0].session };
  if (await atLimit(client, profile)) return { status: 'limit' };
  const normalized = nickname
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
  const slug = Array.from(normalized).slice(0, 64).join('') || 'player';
  // E03. Унікальність гарантує БД, при збігу не втрачаємо транзакцію.
  for (let attempt = 0; attempt < 20; attempt++) {
    const code = String(randomInt(1000000)).padStart(6, '0');
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO games(code,created_by,creator_slug,owner_id,bot_difficulty,creation_id)
   VALUES ($1,$2,$3,$2,$4,$5) ON CONFLICT(code) DO NOTHING RETURNING id`,
      [code, profile, slug, intent.level, intent.actionId],
    );
    const game = rows[0];
    if (!game) continue;
    await client.query('INSERT INTO game_participants(game_id,seat,profile_id) VALUES ($1,1,$2)', [
      game.id,
      profile,
    ]);
    await client.query('INSERT INTO game_versions(game_id,state) VALUES ($1,$2)', [
      game.id,
      { waitingId: randomUUID() },
    ]);
    return { status: 'open', session: code + '-' + slug };
  }
  throw new Error('Не вдалося виділити код партії.');
}

type Change = EntryReply & { changedGame?: string };
export function enterGame(pool: Pool, profile: string, intent: EntryRequest) {
  return transaction<Change>(pool, async (client) => {
    // E03. Всі створення і вступи цього профілю перевіряють ліміт послідовно.
    const {
      rows: [guest],
    } = await client.query<{ nickname: string }>(
      'SELECT nickname FROM profiles WHERE id=$1 FOR UPDATE',
      [profile],
    );
    if (!guest) return { status: 'denied' };
    if (intent.mode === 'create') return create(client, profile, guest.nickname, intent);
    // Той самий порядок блокувань, що у set-ready. Старт і сьоме місце не можуть випередити перевірку.
    const {
      rows: [version],
    } = await client.query<{ game_id: string }>(
      `SELECT v.game_id FROM game_versions v JOIN games g ON g.id=v.game_id
     WHERE g.code=$1 FOR UPDATE OF v`,
      [intent.code],
    );
    if (!version) return { status: 'missing' };
    const gameId = version.game_id;
    const {
      rows: [game],
    } = await client.query<GameLink & { status: string }>(
      `SELECT ${fields},g.status FROM games g WHERE id=$1 FOR UPDATE`,
      [gameId],
    );
    if (!game) return { status: 'missing' };
    const existing = await client.query<{ allowed: boolean }>(
      `SELECT ((${active}) OR r.outcome IS NOT NULL) AS allowed ${participation}
       WHERE p.game_id=$1 AND p.profile_id=$2`,
      [gameId, profile],
    );
    // F02 / F03. Чинний учасник або його результат мають пріоритет над новим входом.
    if (existing.rows[0])
      return existing.rows[0].allowed
        ? { status: 'open', session: game.session }
        : { status: 'denied' };
    if (game.status !== 'waiting') return { status: 'denied' };
    if (await atLimit(client, profile)) return { status: 'limit' };
    const {
      rows: [free],
    } = await client.query<{ seat: number }>(
      `SELECT n AS seat FROM generate_series(1,6) AS n
     WHERE NOT EXISTS(SELECT FROM game_participants WHERE game_id=$1 AND seat=n) ORDER BY n LIMIT 1`,
      [gameId],
    );
    if (!free) return { status: 'full' };
    const key = 'join:' + intent.actionId;
    // Старий запит після видалення не повертає гравця до складу. Потрібен новий намір.
    const previous = await client.query(
      'SELECT FROM game_actions WHERE game_id=$1 AND action_id=$2',
      [gameId, key],
    );
    if (previous.rowCount) return { status: 'denied' };
    const participantId = randomUUID();
    await client.query(
      'INSERT INTO game_participants(game_id,id,seat,profile_id) VALUES ($1,$2,$3,$4)',
      [gameId, participantId, free.seat, profile],
    );
    await client.query(
      `WITH change AS (
      UPDATE game_versions SET version=version+1,updated_at=clock_timestamp() WHERE game_id=$1 RETURNING version
   ) INSERT INTO game_actions(game_id,action_id,actor_id,version,result) SELECT $1,$2,$3,version,$4 FROM change`,
      [gameId, key, participantId, { session: game.session }],
    );
    return { status: 'open', session: game.session, changedGame: gameId };
  });
}
