import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { pool } from './test-database.mts';
import { profileGames } from './history.mts';
import { enterGame, listGames, parseEntry, resolveEntry } from './game-entry.mts';

async function guest() {
  const id = randomUUID();
  await pool.query("INSERT INTO profiles(id,nickname) VALUES ($1,'Олена К.')", [id]);
  return id;
}
const create = () => ({ mode: 'create', actionId: randomUUID(), level: 'high' }) as const;
const join = (code: string) => ({ mode: 'join', actionId: randomUUID(), code }) as const;
async function room(owner: string) {
  const reply = await enterGame(pool, owner, create());
  assert.ok(reply.status === 'open');
  const entry = await resolveEntry(pool, owner, reply.session);
  assert.ok(entry);
  return entry;
}
test('E06. Статистика за ID охоплює обидві вкладки, частка перемог не враховує скасування', async () => {
  const id = await guest();
  assert.deepEqual((await profileGames(pool, id)).stats, {
    win: 0,
    loss: 0,
    cancelled: 0,
    total: 0,
    winRate: null,
  });
  for (const outcome of ['win', 'loss', 'cancelled', 'cancelled']) {
    const creator = outcome === 'win' ? id : await guest();
    const game = await room(creator);
    if (creator !== id) await enterGame(pool, id, join(game.code));
    await pool.query(
      'UPDATE games SET status=$2, started_at=now(),first_turn_at=now(),ended_at=now(),owner_id=NULL WHERE id=$1',
      [game.id, outcome === 'cancelled' ? 'cancelled' : 'finished'],
    );
    await pool.query(
      "INSERT INTO game_results(game_id,participant_id,outcome,assets) SELECT game_id,id,$3,'{}' FROM game_participants WHERE game_id=$1 AND profile_id=$2",
      [game.id, id, outcome],
    );
  }
  await room(id);
  const history = await profileGames(pool, id);
  assert.equal(history.games.length, 5);
  assert.equal(history.games.filter((g) => g.created).length, 2);
  assert.deepEqual(history.stats, { win: 1, loss: 1, cancelled: 2, total: 4, winRate: 50 });
});

test('F02. Сервер перевіряє формат дії, код і складність', async () => {
  const intent = join('008251');
  assert.deepEqual(parseEntry({ ...intent, code: '#008251' }), intent);
  for (const code of [8251, '008251#', '##008251', '00825', '0082510'])
    assert.equal(parseEntry({ ...intent, code }), null);
  assert.equal(parseEntry({ ...create(), level: 'none' }), null);
  assert.equal(parseEntry({ ...create(), actionId: '' }), null);
  assert.equal(await resolveEntry(pool, await guest()), null);
});
test('F02. Одночасний повтор створює одну кімнату з автором, складністю та версією 0', async () => {
  const owner = await guest(),
    intent = create();
  const [a, b] = await Promise.all([
    enterGame(pool, owner, intent),
    enterGame(pool, owner, intent),
  ]);
  assert.deepEqual(a, b);
  assert.ok(a.status === 'open');
  assert.match(a.session, /^[0-9]{6}-олена-к$/);
  const { rows } = await pool.query(
    `SELECT g.created_by,g.owner_id,g.bot_difficulty,p.profile_id,p.seat,v.version,v.state
 FROM games g JOIN game_participants p ON p.game_id=g.id JOIN game_versions v ON v.game_id=g.id WHERE g.created_by=$1`,
    [owner],
  );
  assert.equal(rows.length, 1);
  const { state, ...row } = rows[0];
  assert.ok(state.waitingId);
  assert.deepEqual(row, {
    created_by: owner,
    owner_id: owner,
    profile_id: owner,
    seat: 1,
    bot_difficulty: 'high',
    version: 0,
  });
  await pool.query("UPDATE profiles SET nickname='Олег' WHERE id=$1", [owner]);
  assert.equal((await resolveEntry(pool, owner))?.session, a.session);
});
test('F02. Помилка запису початкової версії відкочує також партію і склад', async () => {
  const owner = await guest();
  await pool.query(
    'ALTER TABLE game_versions ADD CONSTRAINT refuse_zero CHECK(version>0) NOT VALID',
  );
  try {
    await assert.rejects(enterGame(pool, owner, create()), { code: '23514' });
    assert.equal((await pool.query('SELECT FROM games WHERE created_by=$1', [owner])).rowCount, 0);
    assert.equal(
      (await pool.query('SELECT FROM game_participants WHERE profile_id=$1', [owner])).rowCount,
      0,
    );
  } finally {
    await pool.query('ALTER TABLE game_versions DROP CONSTRAINT refuse_zero');
  }
});
test('E03. Боти займають місця. З двох одночасних вступів на шосте місце проходить один', async () => {
  const owner = await guest(),
    a = await guest(),
    b = await guest();
  const game = await room(owner);
  await pool.query(
    "INSERT INTO game_participants(game_id,seat,bot_name) SELECT $1,n,'bot'||n FROM generate_series(2,5) n",
    [game.id],
  );
  const intents = [join(game.code), join(game.code)] as const;
  const results = await Promise.all([
    enterGame(pool, a, intents[0]),
    enterGame(pool, b, intents[1]),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['full', 'open']);
  const winner = results[0]?.status === 'open' ? a : b;
  assert.equal((await enterGame(pool, winner, join(game.code))).status, 'open');
  assert.equal(
    (await pool.query('SELECT FROM game_participants WHERE game_id=$1', [game.id])).rowCount,
    6,
  );
  const removed = await pool.query(
    'DELETE FROM game_participants WHERE game_id=$1 AND profile_id=$2 RETURNING id',
    [game.id, winner],
  );
  assert.equal(await resolveEntry(pool, winner, game.session), null);
  assert.equal((await enterGame(pool, winner, intents[winner === a ? 0 : 1])).status, 'denied');
  assert.equal((await enterGame(pool, winner, join(game.code))).status, 'open');
  const back = await pool.query(
    'SELECT id FROM game_participants WHERE game_id=$1 AND profile_id=$2',
    [game.id, winner],
  );
  assert.notEqual(back.rows[0].id, removed.rows[0].id);
});
test('E03. Створені й приєднані партії разом обмежені трьома навіть при конкуренції', async () => {
  const owner = await guest(),
    b = await guest();
  const first = await room(owner),
    second = await room(b),
    third = await room(b);
  await enterGame(pool, owner, join(second.code));
  await pool.query("UPDATE games SET status='paused',started_at=now() WHERE id=$1", [second.id]);
  const results = await Promise.all([
    enterGame(pool, owner, create()),
    enterGame(pool, owner, join(third.code)),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['limit', 'open']);
  assert.equal((await listGames(pool, owner)).length, 3);
  assert.equal((await enterGame(pool, owner, create())).status, 'limit');
  assert.equal(
    (await enterGame(pool, owner, join((await room(await guest())).code))).status,
    'limit',
  );
  assert.equal((await enterGame(pool, owner, join(second.code))).status, 'open');
  await pool.query(
    "UPDATE games SET status='cancelled',started_at=now(),ended_at=now() WHERE id=$1",
    [first.id],
  );
  assert.equal((await enterGame(pool, owner, create())).status, 'open');
});
test('F03. Після старту учасник відновлює місце без повторної виплати, інші не входять, поразка веде до результату', async () => {
  const owner = await guest(),
    b = await guest(),
    other = await guest();
  const game = await room(owner);
  await enterGame(pool, b, join(game.code));
  await pool.query("UPDATE games SET status='active',started_at=now() WHERE id=$1", [game.id]);
  await pool.query('UPDATE game_versions SET state=$2 WHERE game_id=$1', [
    game.id,
    { debt: 500, secret: 150 },
  ]);
  assert.equal((await enterGame(pool, b, join(game.code))).status, 'open');
  assert.equal((await enterGame(pool, other, join(game.code))).status, 'denied');
  assert.equal(await resolveEntry(pool, other, game.session), null);
  assert.deepEqual(
    (await pool.query('SELECT state,version FROM game_versions WHERE game_id=$1', [game.id])).rows,
    [{ state: { debt: 500, secret: 150 }, version: 1 }],
  );
  await pool.query(
    "INSERT INTO game_results(game_id,participant_id,outcome,assets) SELECT game_id,id,'loss','{}' FROM game_participants WHERE game_id=$1 AND profile_id=$2",
    [game.id, b],
  );
  assert.deepEqual(await listGames(pool, b), []);
  assert.deepEqual(await resolveEntry(pool, b, game.session), { ...game, outcome: 'loss' });
  await pool.query("UPDATE games SET status='finished',ended_at=now() WHERE id=$1", [game.id]);
  const latest = await resolveEntry(pool, b);
  assert.ok(latest?.report);
  const { report, ...link } = latest;
  assert.deepEqual(link, { ...game, outcome: 'loss' });
  assert.equal(report.rows.length, 2);
  assert.equal(report.rows.find((row) => row.self)?.outcome, 'loss');
  assert.doesNotMatch(JSON.stringify(report), /secret/);
});
