import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { applyAction } from './db/actions.mts';
import { migrate } from './db/migrations.mts';
import { transaction } from './db/postgres.mts';
import { migrationRuns, pool, schema } from './test-database.mts';

const initial = { balanceCents: 0, debtCents: 55000 };
const payout = { state: { balanceCents: 45000, debtCents: 0 }, result: { creditedCents: 45000 } };

async function createGame(code: string) {
  const gameId = randomUUID();
  const actorId = randomUUID();
  const profile = randomUUID();
  await transaction(pool, async (client) => {
    await client.query("INSERT INTO profiles (id, nickname) VALUES ($1, 'Олена')", [profile]);
    await client.query(
      `INSERT INTO games (id, code, created_by, creator_slug, owner_id, bot_difficulty)
       VALUES ($1, $2, $3, 'olena', $3, 'medium')`,
      [gameId, code, profile],
    );
    await client.query(
      'INSERT INTO game_participants (game_id, id, seat, profile_id) VALUES ($1, $2, 1, $3)',
      [gameId, actorId, profile],
    );
    await client.query('INSERT INTO game_versions (game_id, state) VALUES ($1, $2)', [
      gameId,
      initial,
    ]);
  });
  return { gameId, actorId, actionId: 'deal-1', expectedVersion: 0 };
}

async function snapshot(gameId: string) {
  const { rows } = await pool.query(
    `SELECT version, state, (SELECT count(*)::int FROM game_actions WHERE game_id = $1) AS actions
     FROM game_versions WHERE game_id = $1`,
    [gameId],
  );
  return rows[0];
}

test('Чиста схема мігрує один раз навіть при одночасному запуску', async () => {
  assert.deepEqual(migrationRuns.flat(), [
    '001_games.sql',
    '002_state.sql',
    '003_guest_sessions.sql',
    '004_creation.sql',
  ]);
  assert.deepEqual(await migrate(pool), []);
  const { rows } = await pool.query(
    'SELECT tablename FROM pg_tables WHERE schemaname = $1 ORDER BY tablename',
    [schema],
  );
  assert.deepEqual(
    rows.map((row) => row.tablename),
    [
      'game_actions',
      'game_participants',
      'game_results',
      'game_versions',
      'games',
      'guest_sessions',
      'profiles',
      'schema_migrations',
    ],
  );
});

test('E03 / E06. Код зберігає нулі, зміна нікнейма не змінює адресу, до старту кімната видаляється без історії', async () => {
  const { gameId } = await createGame('008251');
  await assert.rejects(createGame('008251'), { code: '23505' });
  await assert.rejects(createGame('8251'), { code: '23514' });
  await pool.query(
    "UPDATE profiles SET nickname = 'Ірина' WHERE id = (SELECT created_by FROM games WHERE id = $1)",
    [gameId],
  );
  const { rows } = await pool.query('SELECT code, creator_slug FROM games WHERE id = $1', [gameId]);
  assert.deepEqual(rows, [{ code: '008251', creator_slug: 'olena' }]);
  await pool.query('DELETE FROM games WHERE id = $1', [gameId]);
  assert.equal(await snapshot(gameId), undefined);
  assert.equal((await pool.query("SELECT id FROM profiles WHERE nickname = 'Ірина'")).rowCount, 1);
});

test('E05. Паралельні повтори дають одну виплату, один запис і одну версію', async () => {
  const action = await createGame('000101');
  let calls = 0;
  const run = () =>
    applyAction(pool, action, async (state) => {
      calls++;
      assert.deepEqual(state, initial);
      return payout;
    });
  const replies = await Promise.all([run(), run(), run()]);
  assert.equal(calls, 1);
  assert.deepEqual(replies.map((r) => r.status).sort(), ['applied', 'replayed', 'replayed']);
  for (const reply of replies)
    assert.deepEqual(reply, { status: reply.status, version: 1, result: payout.result });
  assert.deepEqual(await snapshot(action.gameId), { version: 1, state: payout.state, actions: 1 });
  await assert.rejects(
    pool.query(
      `INSERT INTO game_actions (game_id, action_id, actor_id, version, result) VALUES ($1,$2,$3,2,'{}')`,
      [action.gameId, action.actionId, action.actorId],
    ),
    { code: '23505', constraint: 'game_actions_pkey' },
  );
});

test('E05. Після наступної дії повтор повертає саме перший результат', async () => {
  const action = await createGame('000107');
  await applyAction(pool, action, async () => payout);
  const next = { ...action, actionId: 'confirm', expectedVersion: 1 };
  const confirmed = { ...payout.state, confirmed: true };
  await applyAction(pool, next, async () => ({ state: confirmed, result: { confirmed: true } }));
  const replay = await applyAction(pool, action, async () => assert.fail());
  assert.deepEqual(replay, { status: 'replayed', version: 1, result: payout.result });
  assert.deepEqual(await snapshot(action.gameId), { version: 2, state: confirmed, actions: 2 });
});

test('E05. Конкурентна нова дія зі старою версією отримує актуальний стан без запису', async () => {
  const action = await createGame('000102');
  const replies = await Promise.all(
    ['one', 'two'].map((actionId) =>
      applyAction(pool, { ...action, actionId }, async () => payout),
    ),
  );
  assert.deepEqual(
    replies.find((r) => r.status === 'stale'),
    { status: 'stale', version: 1, state: payout.state },
  );
  assert.deepEqual(await snapshot(action.gameId), { version: 1, state: payout.state, actions: 1 });
});

test('E05. Повтор не видає результат іншому учаснику, однакові actionId різних партій незалежні', async () => {
  const first = await createGame('000103');
  const second = await createGame('000104');
  for (const action of [first, second]) {
    assert.equal((await applyAction(pool, action, async () => payout)).status, 'applied');
  }
  const conflict = await applyAction(pool, { ...first, actorId: second.actorId }, async () =>
    assert.fail(),
  );
  assert.deepEqual(conflict, { status: 'unavailable' });
});

test('E05. Помилка вставки дії відкочує версію, стан та супутні записи', async () => {
  const action = await createGame('000105');
  await assert.rejects(
    applyAction(pool, { ...action, actionId: '' }, async (_, client) => {
      await client.query("UPDATE games SET status='active', started_at=now() WHERE id=$1", [
        action.gameId,
      ]);
      return payout;
    }),
    { code: '23514' },
  );
  assert.deepEqual(await snapshot(action.gameId), { version: 0, state: initial, actions: 0 });
  const { rows } = await pool.query('SELECT status FROM games WHERE id=$1', [action.gameId]);
  assert.deepEqual(rows, [{ status: 'waiting' }]);
  assert.equal((await applyAction(pool, action, async () => payout)).status, 'applied');
});

test('S01 / E06. Один підсумок на учасника, перемога бота, збереження попередньої поразки', async () => {
  const { gameId, actorId } = await createGame('000106');
  const botId = randomUUID();
  await pool.query(
    "INSERT INTO game_participants (game_id,id,seat,bot_name) VALUES ($1,$2,2,'Бот1')",
    [gameId, botId],
  );
  await assert.rejects(pool.query("UPDATE games SET status='invalid' WHERE id=$1", [gameId]), {
    code: '23514',
  });
  await pool.query(
    "UPDATE games SET status='finished', started_at=now(), ended_at=now() WHERE id=$1",
    [gameId],
  );
  const addResult = (id: string, outcome: string) =>
    pool.query(
      "INSERT INTO game_results (game_id,participant_id,outcome,assets) VALUES ($1,$2,$3,'{}')",
      [gameId, id, outcome],
    );
  await addResult(actorId, 'loss');
  await assert.rejects(addResult(actorId, 'cancelled'), { code: '23505' });
  await assert.rejects(addResult(randomUUID(), 'win'), { code: '23503' });
  await addResult(botId, 'win');
  const { rows } = await pool.query(
    'SELECT outcome FROM game_results WHERE game_id=$1 ORDER BY outcome',
    [gameId],
  );
  assert.deepEqual(rows, [{ outcome: 'loss' }, { outcome: 'win' }]);
});
