import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, before, test, type TestContext } from 'node:test';
import express from 'express';
import { io, type Socket } from 'socket.io-client';
import type {
  GameEvents,
  GameRequests,
  GameSnapshot,
  ReadyAction,
} from '../src/contracts/game-sync.ts';
import { accessApi } from './access.mts';
import { transaction } from './db/postgres.mts';
import { attachGameSync } from './game-sync.mts';
import { pool } from './test-database.mts';

const http = createServer(
  express().use(
    '/api',
    accessApi(
      () => pool,
      (id) => void games.publishGame(id),
    ),
  ),
);
const games = attachGameSync(http, () => pool);
let base: string;
before(async () => {
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const address = http.address();
  assert.ok(address && typeof address === 'object');
  base = 'http://127.0.0.1:' + address.port;
});
after(async () => {
  await games.close();
});

async function profile() {
  const response = await fetch(base + '/api/profile', {
    method: 'POST',
    headers: { 'X-EMW-Profile': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ nickname: 'Олена' }),
  });
  assert.equal(response.status, 201);
  const { id } = await response.json();
  return { id: id as string, cookie: response.headers.get('set-cookie')!.split(';')[0]! };
}
async function seed(code: string, ...profiles: string[]) {
  const id = randomUUID();
  await transaction(pool, async (client) => {
    await client.query(
      "INSERT INTO games(id,code,created_by,creator_slug,owner_id,bot_difficulty) VALUES ($1,$2,$3,'olena',$3,'low')",
      [id, code, profiles[0]],
    );
    for (const [index, profileId] of profiles.entries()) {
      await client.query(
        'INSERT INTO game_participants(game_id,seat,profile_id) VALUES ($1,$2,$3)',
        [id, index + 1, profileId],
      );
    }
    await client.query('INSERT INTO game_versions(game_id,state) VALUES ($1,$2)', [
      id,
      { waitingId: 'w1', hiddenBid: 150 },
    ]);
  });
  return { id, session: code + '-olena' };
}
type Client = Socket<GameEvents, GameRequests>;
function connect(t: TestContext, session: string, cookie: string) {
  const socket: Client = io(base, {
    auth: { session },
    extraHeaders: { cookie },
    forceNew: true,
    transports: ['websocket'],
    reconnection: false,
  });
  t.after(() => {
    socket.disconnect();
  });
  return socket;
}
function event(socket: Client, name: 'connect' | 'connect_error' | 'update' | 'denied') {
  return new Promise<GameSnapshot | Error | void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(name)), 4000);
    socket.once(name, (value?: GameSnapshot | Error) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}
async function load(socket: Client) {
  if (!socket.connected) await event(socket, 'connect');
  const reply = await socket.timeout(3000).emitWithAck('sync');
  assert.equal(reply.status, 'snapshot');
  return reply.snapshot;
}
function action(gameId: string): ReadyAction {
  return {
    gameId,
    type: 'set-ready',
    waitingId: 'w1',
    ready: true,
    expectedVersion: 0,
    actionId: randomUUID(),
  };
}
function send(socket: Client, intent: ReadyAction) {
  return socket.timeout(3000).emitWithAck('action', intent);
}
test('E05. Підключення вимагає чинної cookie й участі саме в цій партії', async (t) => {
  const a = await profile(),
    b = await profile();
  const game = await seed('008251', a.id);
  for (const cookie of ['', b.cookie]) {
    const error = await event(connect(t, game.session, cookie), 'connect_error');
    assert.ok(error instanceof Error);
    assert.equal(error.message, 'denied');
  }
});

test('E05. Один запис і одна подія на учасника після COMMIT, інша партія ізольована', async (t) => {
  const a = await profile(),
    b = await profile();
  const first = await seed('008252', a.id, b.id),
    second = await seed('008253', a.id);
  const owner = connect(t, first.session, a.cookie),
    peer = connect(t, first.session, b.cookie),
    other = connect(t, second.session, a.cookie);
  const [start, peerStart, otherStart] = await Promise.all([load(owner), load(peer), load(other)]);
  assert.deepEqual(Object.keys(start).sort(), [
    'gameId',
    'participantId',
    'savedAt',
    'status',
    'version',
    'waiting',
  ]);
  assert.equal(start.gameId, first.id);
  assert.equal(otherStart.gameId, second.id);
  assert.notEqual(start.participantId, peerStart.participantId);
  const updates: GameSnapshot[] = [];
  for (const socket of [owner, peer, other]) socket.on('update', (value) => updates.push(value));
  const delivered = Promise.all([event(owner, 'update'), event(peer, 'update')]);
  const intent = { ...action(first.id), actorId: peerStart.participantId };
  const results = await Promise.all([send(owner, intent), send(owner, intent)]);
  const [own, seen] = await delivered;
  assert.ok(own && !(own instanceof Error));
  const receipt = { version: 1, result: { ready: true, waitingId: 'w1' } };
  assert.deepEqual(
    results.sort((a, b) => a.status.localeCompare(b.status)),
    [
      { status: 'applied', ...receipt },
      { status: 'replayed', ...receipt },
    ],
  );
  assert.deepEqual(own, {
    ...start,
    savedAt: own.savedAt,
    version: 1,
    waiting: { id: 'w1', ready: true },
  });
  assert.deepEqual(seen, { ...peerStart, savedAt: own.savedAt, version: 1 });
  const log = await pool.query('SELECT actor_id,version FROM game_actions WHERE game_id=$1', [
    first.id,
  ]);
  assert.deepEqual(log.rows, [{ actor_id: start.participantId, version: 1 }]);
  assert.deepEqual(await send(peer, intent), { status: 'denied' });
  assert.deepEqual(await send(other, intent), { status: 'invalid' });
  assert.deepEqual(await send(peer, action(first.id)), { status: 'stale', snapshot: seen });
  assert.deepEqual(await load(other), otherStart);
  assert.equal(updates.length, 2);
  owner.disconnect();
  const returned = connect(t, first.session, a.cookie);
  assert.deepEqual(await load(returned), { ...own, waiting: { id: 'w1', ready: false } });
  assert.deepEqual(await send(returned, { ...intent, ready: false }), {
    status: 'replayed',
    ...receipt,
  });
  assert.equal((await load(returned)).waiting?.ready, false);
  assert.equal((await load(peer)).version, 1);
});

test('E05 / S06. Невірна фаза, старе очікування й некоректна дія не змінюють версію', async (t) => {
  const a = await profile();
  const game = await seed('008254', a.id);
  const owner = connect(t, game.session, a.cookie);
  await load(owner);
  for (const invalid of [
    { expectedVersion: -1 },
    { waitingId: 'old' },
    { actionId: '' },
    { ready: 'yes' },
  ]) {
    assert.deepEqual(await send(owner, { ...action(game.id), ...invalid } as ReadyAction), {
      status: 'invalid',
    });
  }
  await pool.query("UPDATE games SET status='active',started_at=now() WHERE id=$1", [game.id]);
  assert.deepEqual(await send(owner, action(game.id)), { status: 'invalid' });
  const state = await load(owner);
  assert.equal(state.version, 0);
  assert.equal(state.waiting, null);
});

test('E05. Відкат запису не публікує попередній результат і дозволяє повтор', async (t) => {
  const a = await profile();
  const game = await seed('008256', a.id);
  const owner = connect(t, game.session, a.cookie);
  const start = await load(owner);
  const intent = { ...action(game.id), actionId: 'fail-once' };
  const updates: GameSnapshot[] = [];
  owner.on('update', (value) => updates.push(value));
  // Відмова в журналі після UPDATE знімка у власній тестовій схемі.
  await pool.query(
    "ALTER TABLE game_actions ADD CONSTRAINT fail_once CHECK (action_id <> 'fail-once')",
  );
  try {
    assert.deepEqual(await send(owner, intent), { status: 'error' });
    assert.deepEqual(await load(owner), start);
    assert.equal(updates.length, 0);
  } finally {
    await pool.query('ALTER TABLE game_actions DROP CONSTRAINT fail_once');
  }
  const published = event(owner, 'update');
  assert.equal((await send(owner, intent)).status, 'applied');
  await published;
  assert.deepEqual(
    updates.map((value) => value.version),
    [1],
  );
});

test('E05. Після втрати доступу немає повтору, знімка чи трансляції', async (t) => {
  const a = await profile(),
    b = await profile();
  const game = await seed('008255', a.id, b.id);
  const owner = connect(t, game.session, a.cookie),
    peer = connect(t, game.session, b.cookie);
  await Promise.all([load(owner), load(peer)]);
  const intent = action(game.id);
  const published = event(peer, 'update');
  await send(peer, intent);
  await published;
  await pool.query('UPDATE guest_sessions SET expires_at=now() WHERE profile_id=$1', [b.id]);
  assert.deepEqual(await send(peer, intent), { status: 'denied' });
  assert.deepEqual(await peer.timeout(3000).emitWithAck('sync'), { status: 'denied' });
  const denied = event(peer, 'denied');
  peer.on('update', () => assert.fail('Відкликаний доступ'));
  assert.equal((await send(owner, { ...action(game.id), expectedVersion: 1 })).status, 'applied');
  await denied;
});

test('F03. Друга вкладка не забирає керування й готовність. Інша гра доступна', async (t) => {
  const a = await profile();
  const first = await seed('008257', a.id),
    second = await seed('008258', a.id);
  const owner = connect(t, first.session, a.cookie);
  await load(owner);
  const published = event(owner, 'update');
  await send(owner, action(first.id));
  await published;
  const duplicate = connect(t, first.session, a.cookie);
  await event(duplicate, 'denied');
  assert.equal((await load(owner)).waiting?.ready, true);
  const other = connect(t, second.session, a.cookie);
  assert.equal((await load(other)).gameId, second.id);
  const latest = await fetch(base + '/api/games/latest', { headers: { cookie: a.cookie } });
  assert.equal((await latest.json()).id, second.id);
  assert.equal((await load(owner)).waiting?.ready, true);
  const release = once(games.sockets.sockets.get(owner.id!)!, 'disconnect', {
    signal: AbortSignal.timeout(4000),
  });
  owner.disconnect();
  await release;
  const returned = connect(t, first.session, a.cookie);
  assert.equal((await load(returned)).waiting?.ready, false);
});

test('F02. Приєднання через API оновлює підключеного творця лише один раз', async (t) => {
  const a = await profile(),
    b = await profile();
  const game = await seed('008259', a.id);
  const owner = connect(t, game.session, a.cookie);
  await load(owner);
  const published = event(owner, 'update');
  const changes: GameSnapshot[] = [];
  owner.on('update', (value) => changes.push(value));
  for (const code of ['#008259', '008259']) {
    const response = await fetch(base + '/api/games', {
      method: 'POST',
      headers: { cookie: b.cookie, 'Content-Type': 'application/json', 'X-EMW-Game': '1' },
      body: JSON.stringify({ mode: 'join', actionId: randomUUID(), code }),
    });
    assert.deepEqual(await response.json(), { status: 'open', session: game.session });
  }
  await published;
  assert.equal((await load(owner)).version, 1);
  assert.equal(changes.length, 1);
});
