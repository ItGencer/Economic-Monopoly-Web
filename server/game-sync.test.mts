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
  RoomAction,
  RoomIntent,
} from '../src/contracts/game-sync.ts';
import { accessApi } from './access.mts';
import { transaction } from './db/postgres.mts';
import { attachGameSync } from './game-sync.mts';
import { pool } from './test-database.mts';
import { drawOrder } from './room.mts';
import { profileGames, report } from './history.mts';
import { resolveEntry, listGames } from './game-entry.mts';
import { dealStep, innerOffer } from './inner.mts';
import { beginAuction } from './auction.mts';
import { shareDraw } from './market.mts';
import { imageOffer } from './image.mts';
import { expireTurn, type Session } from './session.mts';
import {
  advancePhase,
  openOffer,
  recordCellResult,
  playTurn,
  projectTurn,
  InvalidAction,
} from './turn.mts';

const http = createServer(
  express().use(
    '/api',
    accessApi(
      () => pool,
      (id) => void games.publishGame(id),
    ),
  ),
);
let time = Date.parse('2026-03-24T12:00:00Z');
const games = attachGameSync(
  http,
  () => pool,
  () => time,
  false, // Кроки бота запускаємо через tick. Таймер людини F07 працює автоматично.
);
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
function connect(t: TestContext, session: string, cookie: string, url = base) {
  const socket: Client = io(url, {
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
function event(socket: Client, name: 'connect' | 'connect_error' | 'update' | 'denied' | 'result') {
  return new Promise<GameSnapshot | Error | void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(name)), 4000);
    socket.once(name, (value?: GameSnapshot | Error) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}
async function load(socket: Client): Promise<GameSnapshot> {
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
function send(socket: Client, intent: RoomAction) {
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
    'opening',
    'participantId',
    'participants',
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
  const participants = own.participants;
  assert.equal(participants.find((row) => row.id === start.participantId)?.ready, true);
  assert.deepEqual(own, {
    ...start,
    participants,
    savedAt: own.savedAt,
    version: 1,
    waiting: { id: 'w1', ready: true },
  });
  assert.deepEqual(seen, { ...peerStart, participants, savedAt: own.savedAt, version: 1 });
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
  const restored = await load(returned);
  assert.equal(
    restored.participants.every((row) => !row.ready),
    true,
  );
  assert.deepEqual(restored, {
    ...own,
    participants: restored.participants,
    waiting: { id: 'w1', ready: false },
  });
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

test('F05. Повторні нічиї змінюють лише порядок усередині групи', () => {
  const dice = [6, 4, 4, 2, 3, 3, 1, 5];
  const result = drawOrder(['a', 'b', 'bot', 'c'], () => dice.shift()!);
  assert.deepEqual(result, {
    order: ['a', 'bot', 'b', 'c'],
    currentId: 'a',
    rolls: { a: [6], b: [4, 3, 1], bot: [4, 3, 5], c: [2] },
  });
  assert.equal(dice.length, 0);
});

test('S01. Старт на 2–6 людей тільки після останнього Ready, без повторної ініціалізації', async (t) => {
  for (let count = 2; count <= 6; count++) {
    const guests = await Promise.all(Array.from({ length: count }, () => profile()));
    const game = await seed('00827' + count, ...guests.map((g) => g.id));
    const sockets = guests.map((g) => connect(t, game.session, g.cookie));
    await Promise.all(sockets.map(load));
    for (const [i, socket] of sockets.entries()) {
      const before = await load(socket);
      assert.equal(before.status, 'waiting');
      assert.equal(before.participants.filter((p) => p.ready).length, i);
      const intent = { ...action(game.id), expectedVersion: i };
      assert.equal((await send(socket, intent)).status, 'applied');
      assert.equal((await send(socket, intent)).status, 'replayed');
    }
    const snapshots = await Promise.all(sockets.map(load));
    for (const state of snapshots) {
      assert.equal(state.status, 'active');
      assert.equal(state.version, count);
      assert.equal(state.opening?.order.length, count);
      assert.deepEqual(state.opening, snapshots[0]!.opening);
    }
  }
});

test('F04 / F05. До шести місць, повтор без дубля, одна ініціалізація та закритий склад', async (t) => {
  const a = await profile();
  const game = await seed('008260', a.id);
  const owner = connect(t, game.session, a.cookie);
  const start = await load(owner);
  for (let version = 0; version < 5; version++) {
    const add = { ...action(game.id), type: 'add-bot', expectedVersion: version } as const;
    assert.equal((await send(owner, add)).status, 'applied');
    assert.equal((await send(owner, add)).status, 'replayed');
  }
  const full = await load(owner);
  assert.deepEqual(
    full.participants.map((p) => p.name),
    ['Олена', 'Бот1', 'Бот2', 'Бот3', 'Бот4', 'Бот5'],
  );
  assert.ok(full.participants.every((p) => p.online && !p.ready));
  assert.equal(
    (await send(owner, { ...action(game.id), type: 'add-bot', expectedVersion: 5 })).status,
    'invalid',
  );
  const last = { ...action(game.id), expectedVersion: 5 };
  assert.equal((await send(owner, last)).status, 'applied');
  const active = await load(owner);
  assert.equal(active.waiting, null);
  assert.equal(active.status, 'active');
  assert.equal(active.version, 6);
  assert.deepEqual(new Set(active.opening?.order), new Set(full.participants.map((p) => p.id)));
  assert.equal(active.opening?.currentId, active.opening?.order[0]);
  assert.equal((await send(owner, last)).status, 'replayed');
  for (const cmd of [
    { type: 'remove', targetId: full.participants[1]!.id },
    { type: 'add-bot' },
    { type: 'delete-room', confirmed: true },
    { type: 'set-ready', ready: false },
  ] as const) {
    assert.equal(
      (await send(owner, { ...action(game.id), ...cmd, expectedVersion: 6 })).status,
      'invalid',
    );
  }
  assert.deepEqual(await load(owner), active);
  const {
    rows: [record],
  } = await pool.query(
    'SELECT v.state,g.started_at,g.first_turn_at FROM game_versions v JOIN games g ON g.id=v.game_id WHERE g.id=$1',
    [game.id],
  );
  assert.ok(record.started_at);
  assert.equal(record.first_turn_at, null);
  assert.deepEqual(record.state.opening, active.opening);
  assert.equal(record.state.currentId, active.opening?.currentId);
  assert.equal(Object.keys(record.state.bank).length, 6);
  for (const company of Object.values(record.state.bank))
    assert.deepEqual(company, { freeShares: 2000, directorId: null, index: null });
  for (const { id } of full.participants) {
    assert.deepEqual(record.state.players[id], {
      balanceCents: 2000000,
      debtCents: 0,
      image: 0,
      cell: 1,
      circle: 'inner',
      stock: 0,
      tenders: [],
      positions: [],
      successfulDeals: 0,
      taxAttemptsUsed: 0,
      hasReachedOuter: false,
      skipTurn: false,
      shares: { Мандри: 0, Пульс: 0, Вольт: 0, Кадр: 0, Висота: 0, Байт: 0 },
    });
  }
  assert.equal(active.participantId, start.participantId);
});

test('F04. Лише творець змінює склад. Після виходу неготового гостя решта стартує', async (t) => {
  const a = await profile(),
    b = await profile();
  const game = await seed('008261', a.id, b.id);
  const owner = connect(t, game.session, a.cookie),
    guest = connect(t, game.session, b.cookie);
  const [initial] = await Promise.all([load(owner), load(guest)]);
  for (const cmd of [
    { type: 'add-bot' },
    { type: 'remove', targetId: initial.participantId },
    { type: 'delete-room', confirmed: true },
  ] as const)
    assert.equal((await send(guest, { ...action(game.id), ...cmd })).status, 'invalid');
  assert.equal((await send(owner, { ...action(game.id), type: 'leave' })).status, 'invalid');
  await send(owner, { ...action(game.id), type: 'add-bot' });
  await send(owner, { ...action(game.id), expectedVersion: 1 });
  const waiting = await load(guest);
  assert.deepEqual(
    waiting.participants.map((p) => p.ready),
    [true, false, true],
  );
  assert.equal(waiting.status, 'waiting');
  assert.equal(
    (await send(guest, { ...action(game.id), type: 'leave', expectedVersion: 2 })).status,
    'applied',
  );
  const active = await load(owner);
  assert.equal(active.status, 'active');
  assert.equal(active.participants.length, 2);
  assert.equal(
    (await pool.query('SELECT FROM game_results WHERE game_id=$1', [game.id])).rowCount,
    0,
  );
});

test('F04. Готовність творця й ботів скидається при розриві, решта зберігає Ready', async (t) => {
  const a = await profile(),
    b = await profile(),
    c = await profile();
  const game = await seed('008262', a.id, b.id, c.id);
  const owner = connect(t, game.session, a.cookie),
    peer = connect(t, game.session, b.cookie);
  await Promise.all([load(owner), load(peer)]);
  await send(owner, { ...action(game.id), type: 'add-bot' });
  await send(owner, { ...action(game.id), expectedVersion: 1 });
  await send(peer, { ...action(game.id), expectedVersion: 2 });
  const release = once(games.sockets.sockets.get(owner.id!)!, 'disconnect', {
    signal: AbortSignal.timeout(4000),
  });
  owner.disconnect();
  await release;
  const current = await load(peer);
  assert.deepEqual(
    current.participants.map((p) => [p.online, p.ready]),
    [
      [false, false],
      [true, true],
      [false, false],
      [false, false],
    ],
  );
  const returned = connect(t, game.session, a.cookie);
  assert.deepEqual(
    (await load(returned)).participants.map((p) => p.ready),
    [false, true, false, false],
  );
  await send(returned, {
    ...action(game.id),
    type: 'remove',
    targetId: current.participants[2]!.id,
    expectedVersion: 3,
  });
  assert.equal((await load(peer)).status, 'waiting');
  await send(returned, { ...action(game.id), expectedVersion: 4 });
  assert.equal((await load(peer)).status, 'active');
});

test('E03. Підтверджене видалення до старту очищає лише одну кімнату без історії', async (t) => {
  const a = await profile(),
    b = await profile();
  const game = await seed('008263', a.id, b.id),
    other = await seed('008264', a.id);
  const owner = connect(t, game.session, a.cookie),
    peer = connect(t, game.session, b.cookie);
  await Promise.all([load(owner), load(peer)]);
  // Некоректний клієнт пропустив підтвердження.
  const unconfirmed: unknown = { ...action(game.id), type: 'delete-room' };
  assert.equal((await send(owner, unconfirmed as RoomAction)).status, 'invalid');
  await send(owner, action(game.id));
  const closed = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('closed')), 4000);
    peer.once('closed', () => {
      clearTimeout(timeout);
      resolve();
    });
  });
  assert.equal(
    (
      await send(owner, {
        ...action(game.id),
        type: 'delete-room',
        confirmed: true,
        expectedVersion: 1,
      })
    ).status,
    'closed',
  );
  await closed;
  for (const table of ['game_actions', 'game_versions', 'game_participants', 'game_results']) {
    assert.equal(
      (await pool.query('SELECT FROM ' + table + ' WHERE game_id=$1', [game.id])).rowCount,
      0,
    );
  }
  assert.equal((await pool.query('SELECT FROM games WHERE id=$1', [game.id])).rowCount, 0);
  assert.equal((await load(connect(t, other.session, a.cookie))).gameId, other.id);
});

async function perform(player: Client, intent: RoomIntent, status = 'applied') {
  const { gameId, version, waiting } = await load(player);
  const result = await send(player, {
    ...intent,
    gameId,
    actionId: randomUUID(),
    expectedVersion: version,
    waitingId: waiting?.id ?? 'active',
  });
  assert.equal(result.status, status);
}
const readyUp = (player: Client) => perform(player, { type: 'set-ready', ready: true });
const surrender = { type: 'surrender', confirmed: true } as const;
async function startSession(t: TestContext, code: string, count = 2, bots = 0) {
  const users = await Promise.all(Array.from({ length: count }, () => profile()));
  const { id, session } = await seed(code, ...users.map((s) => s.id));
  const open = (i: number) => connect(t, session, users[i]!.cookie);
  const clients = users.map((_, i) => open(i));
  const owner = clients[0]!,
    peer = clients[1]!;
  const ids = (await Promise.all(clients.map(load))).map((s) => s.participantId);
  for (let n = 0; n < bots; n++) await perform(owner, { type: 'add-bot' });
  for (const client of clients) await readyUp(client);
  const initial = await load(owner);
  assert.equal(initial.status, 'active');
  async function read() {
    const {
      rows: [row],
    } = await pool.query<{
      state: Session;
      status: string;
      active_ms: string;
      owner_id: string | null;
    }>(
      `SELECT g.status,g.owner_id,g.active_ms,v.state FROM games g JOIN game_versions v ON v.game_id=g.id WHERE g.id=$1`,
      [id],
    );
    return row!;
  }
  async function edit(change: (state: Session) => void) {
    const { state } = await read();
    change(state);
    await pool.query('UPDATE game_versions SET state=$2 WHERE game_id=$1', [id, state]);
  }
  async function drop(index: number) {
    const socket = clients[index]!;
    const released = once(games.sockets.sockets.get(socket.id!)!, 'disconnect');
    socket.disconnect();
    await released;
  }
  async function results() {
    return (await pool.query('SELECT * FROM game_results WHERE game_id=$1 ORDER BY outcome', [id]))
      .rows;
  }
  return { owner, peer, users, initial, clients, open, ids, id, read, edit, drop, results };
}

test('F06 / S06. Розрив у чужий хід, пауза після 70 с, нове Ready і 50 с до пропуску', async (t) => {
  const { owner, ids, id, initial, read, edit, drop, open } = await startSession(t, '009001');
  await edit((s) => {
    s.currentId = ids[0]!;
    s['turn'] = { dice: [3, 3], sale: false, paid: true };
    s['extraTurn'] = true;
  });
  time += 70_000;
  await drop(1);
  const paused = await load(owner);
  assert.equal(paused.status, 'paused');
  assert.notEqual(paused.waiting?.id, 'w1');
  assert.ok(paused.participants.every((p) => !p.ready));
  assert.equal(paused.session?.remainingMs, 50_000);
  assert.equal(paused.session?.runningSince, null);
  await perform(owner, { type: 'add-bot' }, 'invalid');
  assert.equal(
    (await send(owner, { ...action(id), expectedVersion: paused.version })).status,
    'invalid',
  );
  await readyUp(owner);
  time += 500_000;
  assert.equal(await games.tick(id), false);
  const back = open(1);
  const returned = await load(back);
  assert.equal(returned.waiting?.ready, false);
  assert.equal(returned.participants.find((p) => p.owner)?.ready, true);
  await readyUp(back);
  const resumed = await load(owner);
  assert.equal(resumed.status, 'active');
  assert.deepEqual(resumed.opening, initial.opening);
  assert.equal(resumed.session?.remainingMs, 50_000);
  const record = await read();
  assert.equal(record.active_ms, '70000');
  assert.deepEqual(record.state['turn'], { dice: [3, 3], sale: false, paid: true });
  time += 49_999;
  assert.equal(await games.tick(id), false);
  time++;
  // F07. Запланований таймер також може встигнути першим. У журналі має бути одна дія.
  await Promise.all([games.tick(id), games.tick(id)]);
  assert.equal((await load(owner)).version, resumed.version + 1);
  const next = await read();
  assert.equal(next.state.currentId, ids[1]);
  assert.equal(next.state['extraTurn'], false);
  assert.equal(next.active_ms, '120000');
  assert.equal(next.state.clock.idle[ids[0]!], 120_000);
  assert.equal(next.state.clock.idle[ids[1]!], undefined);
});

test('F07. Вибір серед дозволених варіантів, єдиний без жеребу, прийняте не повторюємо', async (t) => {
  const { read } = await startSession(t, '009002');
  const { state } = await read();
  const actor = state.currentId;
  const options = [0, 1, 2, 3].map((n) => ({
    id: 'v' + n,
    label: String(n),
    result: 'Варіант ' + n,
    enabled: n > 0,
    effects: { stock: n },
  }));
  state.phase = 'offer';
  state.pending = { id: randomUUID(), title: 'Вибір', mandatory: true, applied: false, options };
  expireTurn(state, (n) => {
    assert.equal(n, 3);
    return 1;
  });
  assert.equal(state.players[actor]!['stock'], 2);
  assert.deepEqual(state['lastTimeout'], { participantId: actor, choice: 'v2', extraTurn: false });
  for (const applied of [true, false]) {
    state.currentId = actor;
    state.phase = 'offer';
    state.pending = {
      id: randomUUID(),
      title: 'Вибір',
      mandatory: true,
      applied,
      options: options.slice(0, 2),
    };
    expireTurn(state, () => assert.fail('Один варіант'));
    assert.equal(state.players[actor]!['stock'], applied ? 2 : 1);
  }
});

test('F07. П’ять власних інтервалів, пауза, повернення неактивного і відмова у поразці', async (t) => {
  const { id, owner, peer, ids, edit, read } = await startSession(t, '009003');
  await edit((s) => {
    s.currentId = ids[1]!;
  });
  for (let n = 1; n <= 9; n++) {
    time += 120_000;
    assert.equal(await games.tick(id), true);
    const row = await read();
    assert.equal(row.status, n === 9 ? 'paused' : 'active');
    assert.equal(row.state.clock.idle[ids[1]!], Math.ceil(n / 2) * 120_000);
  }
  const paused = await load(owner);
  assert.equal(paused.session?.currentId, ids[0]);
  assert.equal(paused.session?.inactiveId, ids[1]);
  assert.ok(paused.participants.every((p) => !p.ready && !p.absence));
  const intent = {
    type: 'award-loss',
    confirmed: true,
    targetId: ids[1]!,
    reason: 'inactivity',
  } as const;
  await perform(peer, intent, 'invalid');
  await readyUp(peer);
  await perform(owner, intent, 'invalid');
  assert.equal((await read()).state.clock.idle[ids[1]!], 0);
  await readyUp(owner);
  time += 15_000;
  owner.emit('activity');
  const reset = await load(owner);
  assert.equal(reset.session?.idleMs, 0);
  assert.equal(reset.session?.remainingMs, 120_000);
});

test('F08. 10 місцевих днів через зміну часу, повернення та новий відлік, перемога без Ready', async (t) => {
  const { owner, ids, drop, open, clients, results, read } = await startSession(t, '009004');
  const targetId = ids[1]!;
  const intent = { type: 'award-loss', confirmed: true, targetId, reason: 'absence' } as const;
  await drop(1);
  const absence = (await load(owner)).participants.find((p) => p.id === targetId)!.absence!;
  assert.equal(absence.eligibleAt - absence.since, 239 * 3600_000);
  time = absence.eligibleAt - 1;
  await perform(owner, intent, 'invalid');
  time++;
  assert.equal((await results()).length, 0);
  const back = (clients[1] = open(1));
  await load(back);
  await perform(owner, intent, 'invalid');
  await drop(1);
  await perform(owner, intent, 'invalid');
  time += 240 * 3600_000;
  const ended = event(owner, 'result');
  await perform(owner, intent);
  await ended;
  const rows = await results();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].reason, 'Відсутність 10 календарних днів або довше');
  assert.equal(rows[1].participant_id, ids[0]);
  assert.equal(rows[1].reason, 'Єдиний учасник, що залишився');
  assert.equal((await read()).status, 'finished');
});

test('F09. Творець здається, наступний хід бота, права людини по колу, усі активи банку', async (t) => {
  const { owner, peer, ids, initial, edit, read, results } = await startSession(t, '009005', 3, 1);
  const bot = initial.participants.find((p) => p.bot)!.id;
  const [a, b, c] = ids as [string, string, string];
  await edit((s) => {
    s.opening.order = [b, c, a, bot];
    s.currentId = a;
    s.players[a]!.shares['Байт'] = 50;
    s.players[a]!.tenders = ['T1'];
    s.bank['Байт'] = { directorId: a, freeShares: 1950, index: 3 };
  });
  await perform(owner, { ...surrender, confirmed: false } as unknown as RoomAction, 'invalid');
  const before = await read();
  await perform(owner, surrender);
  const { state, status } = await read();
  assert.equal(status, 'active');
  assert.equal(state.currentId, bot);
  assert.deepEqual(state.opening.order, [b, c, bot]);
  assert.deepEqual(state.players[b], before.state.players[b]);
  assert.equal(state.players[a], undefined);
  assert.deepEqual(state.bank['Байт'], { freeShares: 2000, directorId: null, index: null });
  const current = await load(peer);
  assert.equal(current.participants.find((p) => p.owner)?.id, b);
  assert.equal(current.session?.remainingMs, null);
  const rows = await results();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].assets_returned, true);
  assert.deepEqual(rows[0].assets, before.state.players[a]);
  assert.equal(rows[0].reason, 'Добровільна здача');
});

test('F07 / F09. Тільки творець може присудити поразку винуватцю паузи, готові продовжують', async (t) => {
  const { owner, peer, clients, ids, id, edit, read, results } = await startSession(t, '009006', 3);
  const targetId = ids[1]!;
  await edit((s) => {
    s.currentId = targetId;
    s.clock.idle[targetId] = 480_000;
  });
  time += 120_000;
  await games.tick(id);
  const intent = { type: 'award-loss', targetId, reason: 'inactivity', confirmed: true } as const;
  await perform(clients[2]!, intent, 'invalid');
  await perform(owner, { ...intent, targetId: ids[2]! }, 'invalid');
  await perform(owner, { ...intent, reason: 'absence' }, 'invalid');
  await readyUp(owner);
  await readyUp(clients[2]!);
  const ended = event(peer, 'result');
  await perform(owner, intent);
  await ended;
  assert.equal((await read()).status, 'active');
  assert.equal((await results())[0].reason, 'Бездіяльність без повторного Ready');
});

test('F09. Остання людина здається, один бот виграє, кілька завершують без переможця', async (t) => {
  for (const bots of [1, 2]) {
    const { owner, results, read, initial } = await startSession(t, '00901' + bots, 1, bots);
    await perform(owner, surrender);
    const { state, status, owner_id } = await read();
    assert.equal(status, 'finished');
    assert.equal(owner_id, null);
    const rows = await results();
    assert.equal(rows[0].outcome, 'loss');
    assert.equal(rows.length, bots === 1 ? 2 : 1);
    if (bots === 1)
      assert.equal(rows[1].participant_id, initial.participants.find((p) => p.bot)?.id);
    else assert.deepEqual(state['finish'], { winnerId: null, reason: 'Завершено без переможця' });
    const profileId = (
      await pool.query('SELECT created_by FROM games WHERE id=$1', [initial.gameId])
    ).rows[0].created_by;
    const entry = await resolveEntry(pool, profileId);
    assert.equal(entry?.report?.rows.length, bots + 1);
    assert.equal(
      entry?.report?.rows.filter((r) => r.bot && r.outcome === null).length,
      bots === 1 ? 0 : 2,
    );
    const history = await profileGames(pool, profileId);
    assert.equal(history.stats.loss, 1);
    assert.equal(history.stats.cancelled, 0);
    if (bots === 1) assert.match(history.games[0]!.winner!, /Бот/);
    else assert.equal(history.games[0]!.winner, null);
  }
});

test('F06 / F08. Відсутність творця не змінює власника, за ним офлайн й боти', async (t) => {
  const { owner, peer, ids, users, drop, open, results, read } = await startSession(
    t,
    '009015',
    2,
    1,
  );
  await drop(0);
  time += 11 * 86400000;
  const paused = await load(peer);
  assert.equal(paused.status, 'paused');
  assert.ok(
    paused.participants.filter((p) => p.owner || p.bot).every((p) => !p.online && !p.ready),
  );
  await perform(
    peer,
    { type: 'award-loss', reason: 'absence', targetId: ids[0]!, confirmed: true },
    'invalid',
  );
  assert.equal((await read()).owner_id, users[0]!.id);
  assert.equal((await results()).length, 0);
  assert.equal(owner.connected, false);
  const returned = open(0);
  await load(returned);
  await readyUp(returned);
  const next = await load(peer);
  assert.ok(next.participants.filter((p) => p.owner || p.bot).every((p) => p.online && p.ready));
});

test('F09. Здача під час паузи не зачіпає чужий хід і враховує відсутню людину', async (t) => {
  const { owner, peer, ids, drop, edit, read, results } = await startSession(t, '009016', 3);
  await edit((state) => {
    state.currentId = ids[2]!;
    state['turn'] = { dice: [6], paid: true };
  });
  time += 10_000;
  await drop(2);
  await perform(peer, surrender);
  const row = await read();
  assert.equal(row.status, 'paused');
  assert.equal(row.state.currentId, ids[2]);
  assert.deepEqual(row.state['turn'], { dice: [6], paid: true });
  assert.equal(row.state.clock.remainingMs, 110_000);
  await perform(owner, surrender);
  const records = await results();
  assert.equal(records.length, 3);
  assert.equal(records.find((r) => r.outcome === 'win').participant_id, ids[2]);
});

test('E05 / F09. Збій у журналі відкочує поразку, активи й перемогу', async (t) => {
  const { owner, id, read, results } = await startSession(t, '009017');
  const before = await read();
  const state = await load(owner);
  const request = {
    ...surrender,
    gameId: id,
    expectedVersion: state.version,
    waitingId: 'active',
    actionId: 'rollback-loss',
  };
  await pool.query(
    "ALTER TABLE game_actions ADD CONSTRAINT rollback_loss CHECK (action_id <> 'rollback-loss')",
  );
  try {
    assert.equal((await send(owner, request)).status, 'error');
    assert.deepEqual(await read(), before);
    assert.deepEqual(await results(), []);
  } finally {
    await pool.query('ALTER TABLE game_actions DROP CONSTRAINT rollback_loss');
  }
  assert.equal((await send(owner, request)).status, 'applied');
  assert.equal((await results()).length, 2);
});

test('E05 / S03. D20 понад 600 с, приватність, паузи закритих ставок і підвищення, пас за 120 с', async (t) => {
  const { owner, peer, ids, id, read, edit, drop, clients, open } = await startSession(t, '026001');
  const [a, b] = ids as [string, string];
  const { beginAuction, playAuction } = await import('./auction.mts');
  const { shareDraw } = await import('./market.mts');
  await edit((s) => {
    s.currentId = a;
    s.extraTurn = true;
    s.cellResult = { id: 'stop', message: 'Зупинка', choice: null };
    s.bank['Мандри']!.freeShares = 0;
    for (const p of Object.values(s.players)) p.shares['Мандри'] = 1000;
    beginAuction(s, shareDraw(s, 'Мандри')!);
    playAuction(s, a, { type: 'auction', stepId: s.trade!.stepId, decision: 'draw' }, () => 20);
  });
  time += 601000;
  assert.equal(await games.tick(id), false);
  assert.equal((await load(owner)).session!.remainingMs, null);
  async function resume() {
    await drop(1);
    time += 300000;
    const back = (clients[1] = open(1));
    await load(back);
    await readyUp(owner);
    await readyUp(back);
    return back;
  }
  let back = await resume();
  const draw = (await load(back)).turn!.auction!;
  assert.deepEqual(draw.rolls[a], [20]);
  assert.deepEqual(draw.waiting, [b]);
  await perform(back, { type: 'auction', stepId: draw.stepId, decision: 'draw' });
  // За однакових результатів продовжуємо окрему пару кидків.
  while ((await read()).state.phase === 'd20') {
    const stepId = (await read()).state.trade!.stepId;
    for (const player of [owner, back])
      await perform(player, { type: 'auction', stepId, decision: 'draw' });
  }
  const stepId = (await read()).state.trade!.stepId;
  time += 20000;
  await perform(owner, { type: 'auction', stepId, decision: 'bid', amountCents: 500000 });
  assert.deepEqual((await load(back)).turn!.auction!.bids, {});
  assert.deepEqual((await load(owner)).turn!.auction!.bids, { [a]: 500000 });
  time += 50000;
  back = await resume();
  const closed = (await load(back)).turn!.auction!;
  assert.equal(closed.remainingMs, 50000);
  assert.deepEqual(closed.bids, {});
  await perform(owner, { type: 'auction', stepId, decision: 'pass' }, 'invalid');
  await perform(back, { type: 'auction', stepId, decision: 'bid', amountCents: 450000 });
  const raised = (await load(owner)).turn!.auction!;
  assert.equal(raised.leader, a);
  assert.equal(raised.remainingMs, 120000);
  assert.deepEqual(raised.bids, { [a]: 500000, [b]: 450000 });
  time += 47000;
  back = await resume();
  assert.equal((await load(back)).turn!.auction!.remainingMs, 73000);
  time += 72999;
  assert.equal(await games.tick(id), false);
  time++;
  assert.equal(await games.tick(id), true);
  await perform(
    back,
    { type: 'auction', stepId: raised.stepId, decision: 'bid', amountCents: 503000 },
    'invalid',
  );
  assert.equal(await games.tick(id), false);
  const state = (await read()).state;
  assert.equal(state.auctions!.length, 1);
  assert.equal(state.auctions![0]!.bankCents, 125000);
  assert.deepEqual(
    [state.players[a]!.balanceCents, state.players[b]!.balanceCents],
    [1500000, 2375000],
  );
  assert.deepEqual(
    [state.players[a]!.shares['Мандри'], state.players[b]!.shares['Мандри']],
    [1020, 980],
  );
  assert.equal(state.extraTurn, true);
  await perform(owner, { type: 'confirm-result', stepId: 'stop' });
  assert.equal((await load(owner)).turn!.bonus, true);
});

test('F28. Повтор завершальної ставки після розриву не спричиняє другого платежу', async (t) => {
  const { owner, peer, ids, id, read, edit, drop, open } = await startSession(t, '026002');
  const { beginAuction, playAuction } = await import('./auction.mts');
  const { shareDraw } = await import('./market.mts');
  await edit((s) => {
    s.currentId = ids[0]!;
    s.cellResult = { id: 'stop', message: 'Зупинка', choice: null };
    s.bank['Мандри']!.freeShares = 0;
    for (const p of Object.values(s.players)) p.shares['Мандри'] = 1000;
    beginAuction(s, shareDraw(s, 'Мандри')!);
    ids.forEach((actor, i) =>
      playAuction(
        s,
        actor,
        { type: 'auction', stepId: s.trade!.stepId, decision: 'draw' },
        () => 10 + i,
      ),
    );
  });
  const stepId = (await read()).state.trade!.stepId;
  await perform(owner, { type: 'auction', stepId, decision: 'pass' });
  const request = {
    type: 'auction',
    decision: 'bid',
    stepId,
    amountCents: 60000,
    gameId: id,
    actionId: randomUUID(),
    expectedVersion: (await load(peer)).version,
    waitingId: 'active',
  } as const;
  assert.equal((await send(peer, request)).status, 'applied');
  const before = (await read()).state;
  await drop(1);
  const back = open(1);
  await load(back);
  await readyUp(back);
  await readyUp(owner);
  assert.equal((await send(back, request)).status, 'replayed');
  const after = (await read()).state;
  assert.deepEqual(after.auctions, before.auctions);
  assert.deepEqual(after.players, before.players);
  assert.equal(after.players[ids[1]!]!.balanceCents, 1940000);
});

test('F07. Торги та D20 не витрачають час ходу, повторне Ready зберігає фазу й бонус', async (t) => {
  const { owner, clients, drop, open, edit, read, id } = await startSession(t, '009018');
  for (const phase of ['auction', 'd20'] as const) {
    await edit((s) => {
      s['phase'] = phase;
      s['extraTurn'] = true;
      s['turn'] = { bid: 200, remaining: 42000 };
    });
    time += 180000;
    assert.equal(await games.tick(id), false);
    await drop(1);
    await readyUp(owner);
    const back = (clients[1] = open(1));
    await readyUp(back);
    const { state } = await read();
    assert.deepEqual(state.clock.idle, {});
    assert.equal(state['phase'], phase);
    assert.equal(state['extraTurn'], true);
    assert.deepEqual(state['turn'], { bid: 200, remaining: 42000 });
    assert.ok(!JSON.stringify(await load(owner)).includes('"bid"'));
  }
});

test('F07. Сервер запускає таймер сам і сповіщає про наступний хід без запиту гравця', async (t) => {
  const { owner, edit, ids, read } = await startSession(t, '009019');
  await edit((s) => {
    s.currentId = ids[0]!;
    s.clock.remainingMs = 250;
  });
  const snapshot = await load(owner);
  assert.equal(snapshot.session?.remainingMs, 250);
  const next = event(owner, 'update');
  time += 250;
  await next;
  assert.equal((await read()).state.currentId, ids[1]);
});

function prepareOffer(state: Session) {
  const actor = state.currentId;
  advancePhase('active', state, actor, 'move');
  advancePhase('active', state, actor, 'land');
  openOffer('active', state, actor, {
    title: 'Оберіть дію',
    mandatory: true,
    options: [
      {
        id: 'take',
        label: 'Прийняти',
        enabled: true,
        effects: { stock: 12 },
        result: 'Запас поповнено',
      },
      { id: 'decline', label: 'Відмовитися', enabled: true, effects: {}, result: 'Без змін' },
      {
        id: 'closed',
        label: 'Недоступно',
        enabled: false,
        effects: { stock: 88 },
        result: 'Приховано',
      },
    ],
  });
}

test('S01 / S02. Стан сесії обмежує серверні переходи й дозволи людини та бота', async (t) => {
  const { read, initial } = await startSession(t, '017001', 1, 1);
  const { state } = await read();
  const actor = state.currentId;
  assert.equal(initial.turn?.phase, 'before-roll');
  assert.equal(initial.turn?.bonus, false);
  assert.deepEqual(
    initial.turn?.allowed.map((a) => a.intent.type),
    initial.participantId === actor ? ['roll'] : [],
  );
  assert.throws(() => advancePhase('active', state, actor, 'land'), InvalidAction);
  assert.throws(() => advancePhase('active', state, 'unknown', 'move'), InvalidAction);
  prepareOffer(state);
  const intent = projectTurn('active', state, actor)!.allowed[0]!.intent;
  for (const status of ['waiting', 'paused', 'finished', 'cancelled'] as const) {
    const before = structuredClone(state);
    assert.throws(() => playTurn(status, state, actor, intent), InvalidAction);
    assert.throws(() => advancePhase(status, state, actor, 'move'), InvalidAction);
    assert.deepEqual(
      projectTurn(status, state, actor),
      status === 'paused' ? { phase: 'offer', bonus: false, allowed: [] } : null,
    );
    assert.deepEqual(state, before);
  }
  assert.throws(() => openOffer('active', state, actor, state.pending!), InvalidAction);
  assert.throws(() => recordCellResult('active', state, actor, 'Підміна'), InvalidAction);
});

test('E05 / S02. Вибір належить виконавцю, зберігається до показу і переживає дві паузи', async (t) => {
  const { owner, ids, peer, edit, read, drop, open, clients, id } = await startSession(t, '017002');
  const actor = ids[0]!;
  await edit((state) => {
    state.currentId = actor;
    prepareOffer(state);
  });
  const before = await load(owner);
  const stepId = (await read()).state.pending!.id;
  const choice = { type: 'choose-option', stepId, optionId: 'take' } as const;
  assert.deepEqual(
    before.turn?.allowed.map((item) => item.intent),
    [choice, { ...choice, optionId: 'decline' }],
  );
  assert.equal(before.turn?.prompt, 'Оберіть дію');
  assert.ok(!JSON.stringify(before).includes('Запас поповнено'));
  assert.ok(!JSON.stringify(before).includes('effects'));
  assert.deepEqual((await load(peer)).turn, { phase: 'offer', bonus: false, allowed: [] });
  await perform(peer, choice, 'invalid');
  await perform(owner, { ...choice, optionId: 'closed' }, 'invalid');
  await perform(owner, { ...choice, stepId: 'different' }, 'invalid');
  await perform(owner, { type: 'confirm-result', stepId }, 'invalid');
  assert.equal((await load(owner)).version, before.version);

  async function pauseAndResume(blocked: RoomIntent) {
    await drop(1);
    const paused = await load(owner);
    assert.equal(paused.status, 'paused');
    assert.deepEqual(paused.turn?.allowed, []);
    assert.equal(paused.turn?.prompt, undefined);
    assert.equal(paused.turn?.result, undefined);
    const frozen = await read();
    await perform(owner, blocked, 'invalid');
    assert.equal(
      (
        await send(owner, {
          ...blocked,
          gameId: id,
          actionId: randomUUID(),
          expectedVersion: paused.version,
          waitingId: 'active',
        })
      ).status,
      'invalid',
    );
    assert.deepEqual(await read(), frozen);
    await readyUp(owner);
    const back = (clients[1] = open(1));
    await readyUp(back);
    return load(owner);
  }
  const resumed = await pauseAndResume(choice);
  assert.deepEqual(resumed.turn, before.turn);
  const request = {
    ...choice,
    actionId: randomUUID(),
    gameId: id,
    expectedVersion: resumed.version,
    waitingId: 'active',
    effects: { stock: 777 },
    result: 'Підміна',
    extraTurn: true,
  };
  assert.equal((await send(owner, request)).status, 'applied');
  assert.equal((await send(owner, request)).status, 'replayed');
  const result = await load(owner);
  assert.equal(result.turn?.phase, 'result');
  assert.equal(result.turn?.result, 'Запас поповнено');
  assert.equal((await read()).state.players[actor]!['stock'], 12);
  assert.deepEqual((await load(clients[1]!)).turn, { phase: 'result', bonus: false, allowed: [] });
  await perform(owner, choice, 'invalid');
  const confirm = result.turn!.allowed[0]!.intent;
  assert.equal(confirm.type, 'confirm-result');
  assert.notEqual(confirm.stepId, stepId);
  await perform(owner, { ...confirm, stepId }, 'invalid');
  // Після виплати інша серверна зміна не повинна зникнути при ознайомленні.
  await edit((state) => {
    state.players[actor]!['stock'] = 13;
  });
  const restored = await pauseAndResume(confirm);
  assert.deepEqual(restored.turn, result.turn);
  await perform(clients[1]!, confirm, 'invalid');
  const ack = {
    ...confirm,
    gameId: id,
    actionId: randomUUID(),
    expectedVersion: restored.version,
    waitingId: 'active',
  };
  const replies = await Promise.all([send(owner, ack), send(owner, ack)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), ['applied', 'replayed']);
  assert.equal((await send(owner, { ...ack, actionId: randomUUID() })).status, 'stale');
  await perform(owner, confirm, 'invalid');
  const next = await load(owner);
  assert.equal(next.version, restored.version + 1);
  assert.equal(next.session?.currentId, ids[1]);
  assert.equal(next.turn?.phase, 'before-roll');
  const { state } = await read();
  assert.equal(state.pending, undefined);
  assert.equal(state.cellResult, undefined);
  assert.equal(state.players[actor]!['stock'], 13);
  assert.deepEqual(state['lastResult'], {
    participantId: actor,
    decision: 'confirmed',
    choice: 'take',
    message: 'Запас поповнено',
    id: confirm.stepId,
  });
});

test('S02. Вчасне підтвердження після торгів дає один бонус, старий ID не діє в новому ході', async (t) => {
  const { owner, ids, edit, read } = await startSession(t, '017003');
  const actor = ids[0]!;
  function result(s: Session) {
    s.currentId = actor;
    advancePhase('active', s, actor, 'move');
    s.extraTurn = true;
    for (const phase of ['land', 'draw-order', 'auction', 'settled'] as const)
      advancePhase('active', s, actor, phase);
    recordCellResult('active', s, actor, 'Розрахунок виконано');
  }
  await edit(result);
  const confirmation = (await load(owner)).turn!.allowed[0]!.intent;
  time += 119999;
  await perform(owner, confirmation);
  const bonus = await load(owner);
  assert.equal(bonus.turn?.phase, 'before-roll');
  assert.equal(bonus.turn?.bonus, true);
  assert.deepEqual(
    bonus.turn?.allowed.map((a) => a.intent.type),
    ['roll'],
  );
  assert.equal(bonus.session?.currentId, actor);
  assert.equal(bonus.session?.idleMs, 0);
  assert.equal(bonus.session?.remainingMs, 120000);
  assert.equal((await read()).state.extraTurn, false);
  await edit(result);
  await perform(owner, confirmation, 'invalid');
  const current = (await load(owner)).turn!.allowed[0]!.intent;
  await perform(owner, current);
  assert.equal((await load(owner)).session?.currentId, actor);
});

test('F07 / S02. Прострочене підтвердження не повертає бонус, результат залишається', async (t) => {
  const { owner, id, ids, edit, read } = await startSession(t, '017004');
  const actor = ids[0]!;
  await edit((s) => {
    s.currentId = actor;
    s.extraTurn = true;
    advancePhase('active', s, actor, 'move');
    advancePhase('active', s, actor, 'land');
    recordCellResult('active', s, actor, 'Зараховано');
  });
  const start = await load(owner);
  const intent = start.turn!.allowed[0]!.intent;
  time += 120000;
  const reply = await send(owner, {
    ...intent,
    gameId: id,
    actionId: randomUUID(),
    expectedVersion: start.version,
    waitingId: 'active',
  });
  assert.ok(reply.status === 'invalid' || reply.status === 'stale');
  await games.tick(id);
  const { state } = await read();
  assert.equal(state.currentId, ids[1]);
  assert.equal(state.bonusTurn, false);
  assert.equal(state.extraTurn, false);
  assert.deepEqual(state['lastResult'], {
    participantId: actor,
    decision: 'timeout',
    message: 'Зараховано',
    choice: null,
    id: intent.stepId,
  });
});

test('E02 / S04. Позиції спільні, показники належать тільки поточному профілю', async (t) => {
  const { owner, peer, edit, ids, initial } = await startSession(t, '018001', 2, 4);
  assert.equal(initial.participants.length, 6);
  assert.ok(
    initial.participants.every((p) => p.position?.circle === 'inner' && p.position.cell === 1),
  );
  assert.equal(new Set(initial.participants.map((p) => p.position?.seat)).size, 6);
  assert.deepEqual(initial.stats, {
    shares: {},
    tenders: [],
    canSellShares: false,
    balanceCents: 2_000_000,
    debtCents: 0,
    stock: 0,
    image: 0,
    successfulDeals: 0,
    hasReachedOuter: false,
  });
  await edit((s) =>
    Object.assign(s.players[ids[1]!]!, {
      circle: 'outer',
      cell: 39,
      stock: 321,
      hasReachedOuter: true,
      hiddenBid: 777,
    }),
  );
  const first = await load(owner),
    second = await load(peer);
  assert.deepEqual(first.participants, second.participants);
  assert.deepEqual(first.participants.find((p) => p.id === ids[1])?.position, {
    seat: 2,
    circle: 'outer',
    cell: 39,
  });
  assert.equal(first.stats?.stock, 0);
  assert.equal(second.stats?.stock, 321);
  assert.ok(!JSON.stringify(first).includes('hiddenBid'));
  assert.ok(!JSON.stringify(second).includes('hiddenBid'));
});

test('DEV-19 / F12. Власні пакети й тендери, доступ до продажу тільки до свого кидка', async (t) => {
  const { owner, peer, ids, edit, drop, initial } = await startSession(t, '019001');
  assert.equal(initial.stats?.canSellShares, false);
  await edit((s) => {
    s.currentId = ids[0]!;
    Object.assign(s.players[ids[0]!]!, {
      shares: { Мандри: 1020, Кадр: 0 },
      tenders: ['UA', 'США'],
      stock: 123,
      debtCents: 55025,
      balanceCents: 0,
    });
    Object.assign(s.players[ids[1]!]!, { shares: { Вольт: 1 }, tenders: ['AE'] });
  });
  const mine = await load(owner),
    other = await load(peer);
  assert.deepEqual(mine.stats, {
    ...initial.stats,
    shares: { Мандри: 1020 },
    tenders: ['UA', 'США'],
    stock: 123,
    balanceCents: 0,
    debtCents: 55025,
    canSellShares: true,
  });
  assert.deepEqual(other.stats, { ...initial.stats, shares: { Вольт: 1 }, tenders: ['AE'] });
  // F21. Вільний залишок за компаніями публічний, особисті пакети лишаються приватними.
  assert.equal('Мандри' in other.stats.shares, false);
  assert.equal('Вольт' in mine.stats.shares, false);
  assert.deepEqual(mine.freeShares, other.freeShares);
  await edit((s) => {
    s.players[ids[0]!]!['skipTurn'] = true;
  });
  assert.equal((await load(owner)).stats?.canSellShares, false);
  await edit((s) => {
    s.players[ids[0]!]!['skipTurn'] = false;
    s.phase = 'movement';
  });
  assert.equal((await load(owner)).stats?.canSellShares, false);
  await edit((s) => {
    s.currentId = ids[1]!;
    s.phase = 'before-roll';
    s.players[ids[1]!]!['circle'] = 'outer';
  });
  assert.equal((await load(owner)).stats?.canSellShares, false);
  assert.equal((await load(peer)).stats?.canSellShares, true);
  await drop(1);
  assert.equal((await load(owner)).stats, undefined);
});

test('E05 / F15 / F20. Одна виплата й вибір переходу зберігаються після двох пауз', async (t) => {
  const { owner, peer, ids, edit, read, drop, open, id, clients } = await startSession(t, '021001');
  const actor = ids[0]!;
  await edit((s) => {
    s.currentId = actor;
    Object.assign(s.players[actor]!, {
      image: 5,
      balanceCents: 0,
      debtCents: 55000,
      successfulDeals: 4,
    });
    playTurn('active', s, actor, { type: 'roll', stepId: s.rollId! }, () => 1);
    const values = [5, 3];
    s.pending!.inner = dealStep(5, () => values.shift()!);
  });
  const before = await load(owner);
  const accept = before.turn!.allowed[0]!.intent;
  assert.deepEqual(before.turn!.deal, {
    amountCents: 100000,
    index: 5,
    minimum: 0,
    winningFaces: 6,
  });
  assert.equal((await load(peer)).turn!.deal, undefined);
  await perform(peer, accept, 'invalid');
  const pause = async () => {
    const prior = await load(owner);
    await drop(0);
    const returned = open(0);
    await load(returned);
    await readyUp(peer);
    await readyUp(returned);
    const current = await load(returned);
    assert.deepEqual(current.turn, prior.turn);
    return returned;
  };
  const request = {
    ...accept,
    gameId: id,
    expectedVersion: before.version,
    waitingId: 'active',
    actionId: randomUUID(),
  };
  assert.equal((await send(owner, request)).status, 'applied');
  const paid = await load(owner);
  assert.equal(paid.stats?.balanceCents, 45000);
  assert.equal(paid.stats?.debtCents, 0);
  assert.equal(paid.stats?.successfulDeals, 5);
  assert.equal(paid.turn?.firstExit, true);
  const returned = await pause();
  clients[0] = returned;
  assert.equal((await send(returned, request)).status, 'replayed');
  await perform(returned, accept, 'invalid');
  const exit = paid.turn!.allowed[0]!.intent;
  const choice = {
    ...exit,
    gameId: id,
    expectedVersion: (await load(returned)).version,
    waitingId: 'active',
    actionId: randomUUID(),
  };
  assert.equal((await send(returned, choice)).status, 'applied');
  assert.equal((await send(returned, choice)).status, 'replayed');
  await perform(returned, paid.turn!.allowed[1]!.intent, 'invalid');
  const result = await load(returned);
  assert.equal(result.turn?.phase, 'result');
  assert.equal(result.stats?.hasReachedOuter, true);
  assert.equal(result.stats?.balanceCents, 45000);
  const player = (await read()).state.players[actor]!;
  assert.equal(player.circle, 'outer');
  assert.equal(player.cell, 1);
  await drop(0);
  const again = open(0);
  await load(again);
  await readyUp(peer);
  await readyUp(again);
  assert.deepEqual((await load(again)).turn, result.turn);
  await perform(again, result.turn!.allowed[0]!.intent);
  assert.equal((await load(again)).stats?.balanceCents, 45000);
});

test('F16. Лише гравець обирає ставку та парність, повтор не змінює кидок і кошти', async (t) => {
  const { owner, peer, ids, edit, id, read } = await startSession(t, '021002');
  const actor = ids[0]!;
  await edit((s) => {
    s.currentId = actor;
    s.players[actor]!.cell = 12;
    playTurn('active', s, actor, { type: 'roll', stepId: s.rollId! }, () => 1);
  });
  await perform(owner, (await load(owner)).turn!.allowed[0]!.intent);
  const first = await load(owner);
  assert.equal(first.turn?.casinoStake, 100);
  const stakes = first.turn!.allowed.flatMap((a) =>
    a.intent.type === 'set-stake' ? [a.intent] : [],
  );
  assert.deepEqual(
    stakes.map((i) => i.stake),
    Array.from({ length: 20 }, (_, i) => (i + 1) * 100),
  );
  await perform(peer, stakes[4]!, 'invalid');
  await perform(owner, { ...stakes[4]!, stake: 150 }, 'invalid');
  await perform(owner, stakes[4]!);
  await perform(owner, stakes[0]!, 'invalid');
  const wager = await load(owner);
  assert.equal(wager.turn?.casinoStake, 500);
  assert.equal((await load(peer)).turn?.casinoStake, undefined);
  assert.equal(wager.stats!.balanceCents, 2000000);
  const even = wager.turn!.allowed.find((a) => a.label === 'Парне')!.intent;
  const request = {
    ...even,
    gameId: id,
    expectedVersion: wager.version,
    waitingId: 'active',
    actionId: randomUUID(),
  };
  assert.equal((await send(owner, request)).status, 'applied');
  const result = (await read()).state;
  assert.equal((await send(owner, request)).status, 'replayed');
  assert.deepEqual((await read()).state, result);
  assert.ok([2100000, 1950000].includes(result.players[actor]!.balanceCents));
});

test('E05 / F18. Після паузи відновлюються ціни та обмеження, повторна купівля не списує кошти', async (t) => {
  const { owner, peer, ids, edit, id, drop, open } = await startSession(t, '022001');
  const actor = ids[0]!;
  await edit((s) => {
    s.currentId = actor;
    const p = s.players[actor]!;
    Object.assign(p, {
      circle: 'outer',
      hasReachedOuter: true,
      cell: 10,
      image: 17,
      balanceCents: 150000,
    });
    const dice = [1, 2];
    playTurn('active', s, actor, { type: 'roll', stepId: s.rollId! }, () => dice.shift()!);
    const draws = [0, 1, 2];
    Object.assign(
      s.pending!,
      imageOffer(p, 'ad', () => draws.shift()!),
    );
  });
  const offer = (await load(owner)).turn!;
  assert.equal(offer.blocked?.[0]?.reason, 'Межа іміджу +20');
  assert.equal((await load(peer)).turn?.blocked, undefined);
  const buy = offer.allowed[1]!.intent;
  assert.equal(buy.type, 'choose-option');
  assert.equal(buy.optionId, 'image-3');
  await perform(peer, buy, 'invalid');
  await perform(owner, { ...buy, optionId: 'image-5' }, 'invalid');
  await drop(0);
  const returned = open(0);
  await load(returned);
  await readyUp(peer);
  await readyUp(returned);
  const restored = await load(returned);
  assert.deepEqual(restored.turn, offer);
  const request = {
    ...buy,
    gameId: id,
    expectedVersion: restored.version,
    waitingId: 'active',
    actionId: randomUUID(),
  };
  assert.equal((await send(returned, request)).status, 'applied');
  assert.equal((await send(returned, request)).status, 'replayed');
  await perform(returned, offer.allowed[0]!.intent, 'invalid');
  const result = await load(returned);
  assert.equal(result.turn?.phase, 'result');
  assert.equal(result.stats?.balanceCents, 0);
  assert.equal(result.stats?.debtCents, 0);
  assert.equal(result.stats?.image, 20);
});

test('E05 / F17. Повторне Ready та два підтвердження не змінюють подію, борг і колоду', async (t) => {
  const { owner, peer, ids, edit, id, drop, open, read } = await startSession(t, '025001');
  const actor = ids[0]!;
  await edit((s) => {
    assert.equal(s.chanceDeck!.remaining.length, 20);
    s.currentId = actor;
    Object.assign(s.players[actor]!, { balanceCents: 50000, debtCents: 200000 });
    const draws = [19, 1, 2];
    playTurn(
      'active',
      s,
      actor,
      { type: 'roll', stepId: s.rollId! },
      () => 2,
      () => draws.shift()!,
    );
  });
  const before = await load(owner);
  assert.equal(before.turn!.card!.photo, 20);
  assert.equal(before.turn!.card!.amountCents, -150000);
  assert.equal(before.stats!.debtCents, 350000);
  assert.equal(before.stats!.balanceCents, 50000);
  assert.equal((await load(peer)).turn!.card, undefined);
  assert.ok(!JSON.stringify(before).includes('chanceDeck'));
  const saved = (await read()).state;
  await drop(0);
  const returned = open(0);
  await load(returned);
  await readyUp(peer);
  await readyUp(returned);
  const restored = await load(returned);
  assert.deepEqual(restored.turn, before.turn);
  assert.deepEqual(restored.stats, before.stats);
  const intent = restored.turn!.allowed[0]!.intent;
  const request = {
    ...intent,
    gameId: id,
    expectedVersion: restored.version,
    waitingId: 'active',
    actionId: randomUUID(),
  };
  const replies = await Promise.all([send(returned, request), send(returned, request)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), ['applied', 'replayed']);
  await perform(returned, intent, 'invalid');
  const final = (await read()).state;
  assert.deepEqual(final.chanceDeck, saved.chanceDeck);
  assert.deepEqual(final.players, saved.players);
  assert.deepEqual(final['lastResult'], {
    ...saved.cellResult,
    participantId: actor,
    decision: 'confirmed',
  });
});

test('E05 / F24. Попередження і результат зберігаються після пауз, рішення для зупинки одноразове', async (t) => {
  const { owner, peer, ids, edit, id, drop, open, read, clients } = await startSession(t, '023001');
  const actor = ids[0]!;
  await edit((s) => {
    s.currentId = actor;
    Object.assign(s.players[actor]!, {
      circle: 'outer',
      hasReachedOuter: true,
      cell: 29,
      taxAttemptsUsed: 1,
    });
    playTurn('active', s, actor, { type: 'roll', stepId: s.rollId! }, () => 2);
  });
  const before = (await load(owner)).turn!;
  assert.deepEqual(before.tax, {
    balanceCents: 2000000,
    attemptsUsed: 1,
    vatCents: 400000,
    militaryCents: 100000,
    socialCents: 40000,
    totalCents: 540000,
    afterPaymentCents: 1460000,
    risk: {
      attempt: 2,
      chance: 25,
      multiplier: 5,
      liabilityCents: 2700000,
      remainingCents: 0,
      shortageCents: 700000,
    },
  });
  const pay = before.allowed[0]!.intent;
  const risk = before.allowed[1]!.intent;
  assert.equal((await load(peer)).turn!.tax, undefined);
  await perform(peer, risk, 'invalid');
  async function reconnect() {
    await drop(0);
    const socket = (clients[0] = open(0));
    await load(socket);
    await readyUp(peer);
    await readyUp(socket);
    return socket;
  }
  const returned = await reconnect();
  const restored = await load(returned);
  assert.deepEqual(restored.turn, before);
  const request = {
    ...risk,
    gameId: id,
    expectedVersion: restored.version,
    waitingId: 'active',
    actionId: randomUUID(),
  };
  const results = await Promise.all([send(returned, request), send(returned, request)]);
  assert.deepEqual(results.map((r) => r.status).sort(), ['applied', 'replayed']);
  const outcome = (await read()).state.cellResult!.taxResult!;
  assert.equal(outcome.stopId, risk.stepId);
  assert.ok(outcome.roll !== null && outcome.roll >= 1 && outcome.roll <= 100);
  const won = outcome.roll <= 25;
  assert.deepEqual(
    [
      outcome.taxAttemptsUsed,
      outcome.liabilityCents,
      outcome.balanceCents,
      outcome.debtCents,
      outcome.circle,
      outcome.cell,
    ],
    won ? [2, 0, 2000000, 0, 'outer', 33] : [2, 2700000, 0, 700000, 'inner', 1],
  );
  const result = await load(returned);
  const resumed = await reconnect();
  assert.deepEqual((await load(resumed)).turn, result.turn);
  assert.equal((await send(resumed, request)).status, 'replayed');
  await perform(resumed, risk, 'invalid');
  await perform(resumed, pay, 'invalid');
  assert.deepEqual((await read()).state.cellResult?.taxResult, outcome);
  await perform(resumed, result.turn!.allowed[0]!.intent);
  const bonus = await load(resumed);
  assert.equal(bonus.turn?.bonus, true);
  assert.ok(bonus.turn!.allowed[0]!.label.includes(won ? '2D6' : '1D6'));
});

test('F12 / F21. Повторний викуп і купівля, збереження запасу та спільного залишку після паузи', async (t) => {
  const { owner, peer, ids, edit, read, drop, open, id } = await startSession(t, '024001');
  const actor = ids[0]!;
  await edit((s) => {
    s.currentId = actor;
    Object.assign(s.players[actor]!, {
      circle: 'outer',
      cell: 2,
      hasReachedOuter: true,
      stock: 540,
      shares: { Мандри: 604 },
    });
    Object.assign(s.bank['Мандри']!, { freeShares: 1396 });
  });
  const initial = await load(owner);
  const sale = {
    type: 'sell-shares' as const,
    company: 'Мандри',
    quantity: 1,
    stepId: initial.turn!.allowed[0]!.intent.stepId,
  };
  await perform(peer, sale, 'invalid');
  await perform(owner, { ...sale, quantity: 1.25 }, 'invalid');
  const req = {
    ...sale,
    gameId: id,
    actionId: randomUUID(),
    expectedVersion: initial.version,
    waitingId: 'active',
  };
  assert.equal((await send(owner, req)).status, 'applied');
  assert.equal((await send(owner, req)).status, 'replayed');
  await perform(owner, sale, 'invalid');
  assert.equal((await load(peer)).freeShares?.['Мандри'], 1397);
  await edit((s) => {
    const dice = [1, 2];
    playTurn('active', s, actor, { type: 'roll', stepId: s.rollId! }, () => dice.shift()!);
  });
  const current = await load(owner);
  assert.equal(current.stats?.stock, 2349);
  assert.equal((await load(peer)).turn?.market, undefined);
  await drop(1);
  const returned = open(1);
  await load(returned);
  await readyUp(owner);
  await readyUp(returned);
  const after = await load(owner);
  assert.deepEqual(after.turn, current.turn);
  const buy = after.turn!.allowed[0]!.intent;
  assert.equal(buy.type, 'choose-option');
  const purchase = {
    ...buy,
    quantity: 100,
    gameId: id,
    actionId: randomUUID(),
    expectedVersion: after.version,
    waitingId: 'active',
  };
  assert.equal((await send(owner, purchase)).status, 'applied');
  assert.equal((await send(owner, purchase)).status, 'replayed');
  await perform(owner, { ...buy, quantity: 1 }, 'invalid');
  const p = (await read()).state.players[actor]!;
  assert.deepEqual([p.stock, p.shares['Мандри'], p.balanceCents], [2349, 703, 1702400]);
  assert.equal((await load(returned)).freeShares?.['Мандри'], 1297);
});

test('F25 / E05. Індекс, ID і перший кидок збережені після повторів і двох пауз', async (t) => {
  const { owner, peer, ids, edit, id, read, drop, clients, open } = await startSession(t, '027001');
  const actor = ids[0]!;
  await edit((s) => {
    s.currentId = actor;
    Object.assign(s.players[actor]!, {
      circle: 'outer',
      hasReachedOuter: true,
      cell: 6,
      image: 20,
      shares: { Мандри: 1020 },
    });
    s.bank['Мандри']!.freeShares = 980;
    playTurn('active', s, actor, { type: 'roll', stepId: s.rollId! }, () => 1);
  });
  const select = (await load(owner)).turn!.allowed[0]!.intent;
  await perform(peer, select, 'invalid');
  await perform(owner, select);
  const warning = await load(owner);
  assert.deepEqual(warning.turn!.director, { kind: 'confirm', company: 'Мандри', image: 20 });
  const request = {
    ...warning.turn!.allowed[0]!.intent,
    gameId: id,
    waitingId: 'active',
    actionId: randomUUID(),
    expectedVersion: warning.version,
  };
  const replies = await Promise.all([send(owner, request), send(owner, request)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), ['applied', 'replayed']);
  const step = (await load(owner)).turn!.director!;
  assert.equal(step.kind, 'roll');
  assert.ok([2, 3, 4, 5].includes(step.index));
  assert.equal((await load(peer)).turn!.director, undefined);
  async function resume() {
    await drop(1);
    assert.equal(await games.tick(id), false);
    const back = (clients[1] = open(1));
    await load(back);
    await readyUp(owner);
    await readyUp(back);
  }
  await resume();
  assert.deepEqual((await load(owner)).turn!.director, step);
  assert.equal((await send(owner, request)).status, 'replayed');
  const roll = (await load(owner)).turn!.allowed[0]!.intent;
  await perform(owner, roll);
  const first = (await read()).state.pending!.director!;
  assert.equal(first.kind, 'roll');
  assert.ok(first.playerDie);
  await resume();
  assert.deepEqual((await read()).state.pending!.director, first);
  await perform(owner, roll, 'invalid');
  time += 500;
  assert.equal(await games.tick(id), true);
  const state = (await read()).state;
  assert.equal(state.cellResult!.contest!.attemptId, step.attemptId);
  assert.equal(state.cellResult!.contest!.playerDie, first.playerDie);
  assert.equal(state.bank['Мандри']!.directorId, actor);
  assert.equal(state.bank['Мандри']!.index, step.index);
  assert.deepEqual((await load(owner)).stats!.directorCards, [
    { company: 'Мандри', index: step.index },
  ]);
  assert.equal(await games.tick(id), false);
});

for (const mode of ['confirm', 'timeout', 'bot'] as const) {
  test(
    'F26 / S05. Перемога без повторного ходу, один підсумок на учасника · ' + mode,
    async (t) => {
      const { owner, ids, edit, id, read, results } = await startSession(
        t,
        mode === 'confirm' ? '027002' : mode === 'timeout' ? '027003' : '027004',
        2,
        mode === 'bot' ? 1 : 0,
      );
      await edit((s) => {
        const actor = mode === 'bot' ? s.opening.order.find((p) => !ids.includes(p))! : ids[0]!;
        s.currentId = actor;
        const p = s.players[actor]!;
        Object.assign(p, { circle: 'outer', hasReachedOuter: true, cell: 6, image: -10 });
        for (const name of ['Мандри', 'Вольт']) {
          p.shares[name] = 1020;
          p.positions.push(name);
          Object.assign(s.bank[name]!, { freeShares: 980, directorId: actor, index: 5 });
        }
        playTurn('active', s, actor, { type: 'roll', stepId: s.rollId! }, () => 1);
        const dice = [5, 6];
        playTurn(
          'active',
          s,
          actor,
          { type: 'choose-option', stepId: s.pending!.id, optionId: 'final' },
          () => dice.shift()!,
        );
      });
      const snapshot = await load(owner);
      assert.equal(snapshot.turn!.winnerId, snapshot.session!.currentId);
      assert.equal((await results()).length, 0);
      if (mode === 'confirm') {
        await perform(owner, surrender, 'invalid');
        await perform(owner, snapshot.turn!.allowed[0]!.intent);
      } else {
        if (mode !== 'bot') time += 120000;
        assert.equal(await games.tick(id), true);
      }
      const { state, status } = await read();
      assert.equal(status, 'finished');
      assert.equal(state.clock, undefined);
      assert.equal(state.pending, undefined);
      assert.equal(state.players, undefined);
      const finish = state['finish'] as { winnerId: string; finalScore: { total: number } };
      assert.equal(finish.finalScore.total, 55);
      assert.equal(await games.tick(id), false);
      const rows = await results();
      assert.equal(rows.length, mode === 'bot' ? 3 : 2);
      assert.equal(rows.filter((r) => r.outcome === 'win').length, 1);
      assert.equal(rows.find((r) => r.outcome === 'win')!.participant_id, finish.winnerId);
      assert.equal(rows.find((r) => r.outcome === 'win')!.assets.directorCards.length, 2);
      if (mode === 'bot') assert.match(JSON.stringify(state['finish']), /Бот/);
    },
  );
}

test('F23. Перепідключення після першого D20 продовжує той самий продаж', async (t) => {
  const { owner, ids, edit, read, drop, open, id } = await startSession(t, '024002');
  const actor = ids[0]!;
  await edit((s) => {
    s.currentId = actor;
    Object.assign(s.players[actor]!, {
      circle: 'outer',
      cell: 4,
      hasReachedOuter: true,
      stock: 25000,
      image: 20,
    });
    const dice = [1, 2];
    playTurn('active', s, actor, { type: 'roll', stepId: s.rollId! }, () => dice.shift()!);
  });
  const sell = (await load(owner)).turn!.allowed[0]!.intent;
  assert.equal(sell.type, 'choose-option');
  await perform(owner, { ...sell, quantity: 25001 }, 'invalid');
  await perform(owner, { ...sell, quantity: 25000 });
  const first = (await read()).state.clientRoll!;
  assert.equal(first.quantity, 25000);
  await drop(1);
  assert.equal(await games.tick(id), false);
  const peer = open(1);
  await load(peer);
  await readyUp(owner);
  await readyUp(peer);
  assert.deepEqual((await read()).state.clientRoll, first);
  await perform(owner, { ...sell, quantity: 5 }, 'invalid');
  time += 500;
  assert.equal(await games.tick(id), true);
  const done = (await read()).state;
  const result = done.cellResult!.clientResult!;
  assert.equal(result.playerDie, first.playerDie);
  assert.equal(done.players[actor]!.stock, 0);
  assert.equal(done.players[actor]!.balanceCents, 2000000 + result.revenueCents);
  assert.equal(await games.tick(id), false);
});

test('F22. Платник і власник отримують окремі результати одного переказу за тендер', async (t) => {
  const { owner, peer, ids, edit } = await startSession(t, '024003');
  const actor = ids[0]!,
    recipient = ids[1]!;
  await edit((s) => {
    s.currentId = actor;
    Object.assign(s.players[actor]!, {
      circle: 'outer',
      cell: 6,
      hasReachedOuter: true,
      balanceCents: 40000,
    });
    Object.assign(s.players[recipient]!, {
      tenders: ['США'],
      balanceCents: 0,
      debtCents: 40000,
      hasReachedOuter: true,
    });
    const dice = [1, 2];
    playTurn('active', s, actor, { type: 'roll', stepId: s.rollId! }, () => dice.shift()!);
  });
  const payer = await load(owner),
    receiver = await load(peer);
  assert.equal(payer.turn?.recipientId, recipient);
  assert.equal(payer.tenderOwners?.['США'], recipient);
  assert.equal(payer.stats?.debtCents, 15000);
  assert.equal(payer.tenderReceipt, undefined);
  assert.match(receiver.tenderReceipt!, /150/);
  assert.equal(receiver.stats?.balanceCents, 15000);
  assert.deepEqual(receiver.turn?.allowed, []);
});

test('DEV-20. Один кидок після двох запитів, повернення до того самого результату після паузи', async (t) => {
  const { owner, peer, ids, id, edit, read, drop, open } = await startSession(t, '020001');
  await edit((s) => {
    s.currentId = ids[0]!;
    s.opening.order = ids;
  });
  const before = await load(owner);
  const intent = before.turn!.allowed[0]!.intent;
  assert.equal(intent.type, 'roll');
  await perform(peer, intent, 'invalid');
  await perform(owner, { ...intent, stepId: 'expired' }, 'invalid');
  const request = {
    ...intent,
    waitingId: 'active',
    gameId: id,
    actionId: randomUUID(),
    expectedVersion: before.version,
  };
  const replies = await Promise.all([send(owner, request), send(owner, request)]);
  assert.deepEqual(replies.map((r) => r.status).sort(), ['applied', 'replayed']);
  const after = await load(owner);
  assert.equal(after.version, before.version + 1);
  const move = after.turn!.movement!;
  assert.equal(after.turn?.phase, ['deal', 'image'].includes(move.cellType) ? 'offer' : 'result');
  assert.equal(move.dice.length, 1);
  assert.equal(move.path.length, move.dice[0]);
  assert.equal((await read()).state.players[ids[0]!]!.cell, move.dice[0]! + 1);
  const observer = await load(peer);
  assert.deepEqual(observer.turn?.movement, move);
  assert.deepEqual(observer.turn?.allowed, []);
  assert.equal(observer.turn?.result, undefined);
  await perform(owner, intent, 'invalid');
  time += 70000;
  await drop(1);
  const paused = await load(owner);
  assert.equal(paused.session?.remainingMs, 50000);
  assert.deepEqual(paused.turn?.allowed, []);
  const resumed = open(1);
  await load(resumed);
  await readyUp(owner);
  await readyUp(resumed);
  const restored = await load(owner);
  assert.deepEqual(restored.turn, after.turn);
  assert.equal(restored.session?.remainingMs, 50000);
  if (restored.turn?.phase === 'offer') {
    await perform(
      owner,
      restored.turn.allowed.find(
        (a) => a.intent.type === 'choose-option' && a.intent.optionId === 'decline',
      )!.intent,
    );
  }
  await perform(owner, (await load(owner)).turn!.allowed[0]!.intent);
  assert.equal((await read()).state.currentId, ids[1]);
  assert.equal((await send(owner, request)).status, 'replayed');
  assert.equal((await read()).state.players[ids[0]!]!.cell, move.dice[0]! + 1);
});

test('DEV-20. Пропуск оброблено до появи продажу, Фарт відновлюється з паузи', async (t) => {
  const { owner, ids, edit, read, drop, open } = await startSession(t, '020002');
  const actor = ids[0]!;
  await edit((s) => {
    s.opening.order = ids;
    s.currentId = actor;
    Object.assign(s.players[actor]!, { circle: 'outer', cell: 14 });
    Object.assign(s.players[ids[1]!]!, { shares: { Мандри: 100 }, skipTurn: true });
    playTurn('active', s, actor, { type: 'roll', stepId: s.rollId! }, () => 3);
  });
  const lucky = await load(owner);
  assert.match(lucky.turn!.result!, /Фарт/);
  await drop(1);
  const returned = open(1);
  await load(returned);
  await readyUp(returned);
  await readyUp(owner);
  await perform(owner, lucky.turn!.allowed[0]!.intent);
  const bonus = await load(owner);
  assert.equal(bonus.turn?.luckyBonus, true);
  assert.match(bonus.turn!.allowed[0]!.label, /2D6/);
  await edit((s) => {
    const dice = [1, 2];
    playTurn('active', s, actor, bonus.turn!.allowed[0]!.intent, () => dice.shift()!);
  });
  await perform(owner, (await load(owner)).turn!.allowed[0]!.intent);
  const skipped = await load(returned);
  assert.equal(skipped.session?.round, 2);
  assert.equal(skipped.session?.currentId, actor);
  assert.deepEqual(skipped.turn?.skipped, [ids[1]]);
  assert.deepEqual(skipped.turn?.allowed, []);
  assert.equal(skipped.stats?.canSellShares, false);
  assert.equal((await read()).state.players[ids[1]!]!.skipTurn, false);
});

test('F31. Вибуття першого учасника зберігає номер раунду', async (t) => {
  const { owner, ids, edit, read } = await startSession(t, '020004', 3);
  await edit((s) => {
    s.opening.order = ids;
    s.currentId = ids[0]!;
  });
  await perform(owner, surrender);
  const { state } = await read();
  assert.equal(state.currentId, ids[1]);
  assert.equal(state.round, 1);
});

test('E07.10 / S01. Рівень із БД визначає ставку, під час паузи немає вибору чи підтвердження', async (t) => {
  const { owner, initial, edit, id, read, drop, open } = await startSession(t, '028001', 2, 1);
  const bot = initial.participants.find((p) => p.bot)!.id;
  for (const [level, stake] of [
    ['low', 400],
    ['medium', 1000],
    ['high', 2000],
  ] as const) {
    await pool.query('UPDATE games SET bot_difficulty=$2 WHERE id=$1', [id, level]);
    await edit((s) => {
      s.currentId = bot;
      s.phase = 'cell';
      s.players[bot]!.balanceCents = 2_000_000;
      openOffer('active', s, bot, innerOffer({ kind: 'bet', stake: 100 }));
    });
    assert.equal(await games.tick(id), true);
    assert.deepEqual((await read()).state.pending?.inner, { kind: 'bet', stake });
  }
  async function pause() {
    await drop(1);
    const paused = await load(owner);
    assert.equal(paused.status, 'paused');
    const frozen = await read();
    time += 600_000;
    assert.equal(await games.tick(id), false);
    assert.deepEqual(await read(), frozen);
    const returned = open(1);
    await load(returned);
    await readyUp(owner);
    assert.equal(await games.tick(id), false);
    await readyUp(returned);
    assert.equal((await load(owner)).status, 'active');
    return returned;
  }
  const peer = await pause();
  assert.equal(await games.tick(id), true);
  const result = await read();
  assert.equal(result.state.phase, 'result');
  assert.ok([1_800_000, 2_400_000].includes(result.state.players[bot]!.balanceCents));
  const released = once(games.sockets.sockets.get(peer.id!)!, 'disconnect');
  peer.disconnect();
  await released;
  assert.equal((await load(owner)).status, 'paused');
  assert.equal(await games.tick(id), false);
  assert.deepEqual((await read()).state.cellResult, result.state.cellResult);
});

test('E07.10 / F28. Бот відповідає на торгах у чужий хід тільки після Ready, закрита сума прихована', async (t) => {
  const { owner, ids, initial, edit, id, read, drop, open } = await startSession(t, '028002', 2, 1);
  const bot = initial.participants.find((p) => p.bot)!.id;
  await edit((s) => {
    s.currentId = ids[0]!;
    s.bank['Мандри']!.freeShares = 0;
    s.players[bot]!.shares['Мандри'] = 1000;
    s.players[s.currentId]!.shares['Мандри'] = 1000;
    beginAuction(s, shareDraw(s, 'Мандри')!);
    const trade = s.trade!;
    trade.stage = 'closed';
    trade.remainingMs = 120000;
    s.phase = 'auction';
  });
  await drop(1);
  assert.equal((await load(owner)).status, 'paused');
  const frozen = await read();
  time += 120000;
  assert.equal(await games.tick(id), false);
  assert.deepEqual(await read(), frozen);
  const returned = open(1);
  await readyUp(returned);
  await readyUp(owner);
  assert.equal(await games.tick(id), true);
  assert.equal((await read()).state.trade!.bids[bot], 60750);
  assert.deepEqual((await load(owner)).turn?.auction?.bids, {});
  assert.equal(await games.tick(id), false);
});

test('S01. Після Ready сервер сам проводить хід бота й передає чергу людині', async (t) => {
  const { initial, edit, id, drop, users, ids } = await startSession(t, '028003', 1, 1);
  const bot = initial.participants.find((p) => p.bot)!.id;
  await edit((s) => {
    s.currentId = bot;
    s.phase = 'cell';
    openOffer('active', s, bot, innerOffer({ kind: 'bet', stake: 100 }));
  });
  await drop(0);
  await games.tick(id);
  const live = createServer();
  const automatic = attachGameSync(live, () => pool);
  t.after(async () => {
    await automatic.close();
  });
  live.listen(0, '127.0.0.1');
  await once(live, 'listening');
  const address = live.address();
  assert.ok(address && typeof address === 'object');
  const owner = connect(t, '028003-olena', users[0]!.cookie, 'http://127.0.0.1:' + address.port);
  assert.equal((await load(owner)).status, 'paused');
  const phases: string[] = [];
  const finished = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Не передано чергу після ходу бота')), 5000);
    owner.on('update', (snapshot) => {
      if (snapshot.status !== 'active') return;
      phases.push(snapshot.turn!.phase);
      if (snapshot.session?.currentId === ids[0]) {
        clearTimeout(timeout);
        resolve();
      }
    });
  });
  await readyUp(owner);
  await finished;
  assert.deepEqual(phases, ['offer', 'offer', 'result', 'before-roll']);
});

const cancelGame = { type: 'cancel-game', confirmed: true } as const;
test('F10. Тільки творець після підтвердження. До першого ходу скасування видно лише в історії', async (t) => {
  const { owner, peer, users, id, read, results } = await startSession(t, '029001');
  await perform(peer, cancelGame, 'invalid');
  await perform(
    owner,
    { type: 'cancel-game', confirmed: false } as unknown as RoomIntent,
    'invalid',
  );
  time += 3200;
  const ended = event(peer, 'result');
  await perform(owner, cancelGame);
  await ended;
  const row = await read();
  assert.equal(row.status, 'cancelled');
  assert.equal(row.active_ms, '3200');
  assert.equal(row.owner_id, null);
  assert.equal(row.state.players, undefined);
  assert.equal(await games.tick(id), false);
  assert.equal((await results()).length, 2);
  for (const [i, user] of users.entries()) {
    assert.deepEqual(await listGames(pool, user.id), []);
    const response = await fetch(base + '/api/profile/games', { headers: { cookie: user.cookie } });
    assert.equal(response.status, 200);
    const history = await response.json();
    assert.deepEqual(history.stats, { win: 0, loss: 0, cancelled: 0, total: 0, winRate: null });
    assert.equal(history.games[0].created, i === 0);
    assert.equal(history.games[0].historyOnly, true);
    assert.equal(history.games[0].outcome, 'cancelled');
    const entry = await resolveEntry(pool, user.id);
    assert.equal(entry?.report?.rows.length, 2);
    assert.equal(entry?.report?.rows[i]?.self, true);
  }
  assert.equal((await fetch(base + '/api/profile/games')).status, 401);
  assert.equal(await report(pool, (await profile()).id, id), undefined);
});

test('F09 / F10. Скасування на паузі зберігає поразку, активи, автора й тільки активний час', async (t) => {
  const { owner, peer, users, id, read, edit, results, drop, ids } = await startSession(
    t,
    '029002',
    3,
    1,
  );
  await edit((s) => {
    s.currentId = ids[0]!;
    s.opening.order = [...ids, s.opening.order.find((i) => !ids.includes(i))!];
    const p = s.players[s.currentId]!;
    p.stock = 270;
    p.shares['Мандри'] = 1020;
    p.positions = ['Мандри'];
    p.tenders = ['США'];
    Object.assign(s.bank['Мандри']!, { freeShares: 980, directorId: s.currentId, index: 4 });
  });
  time += 2000;
  await perform(owner, (await load(owner)).turn!.allowed[0]!.intent);
  await perform(owner, surrender);
  const prior = await resolveEntry(pool, users[0]!.id);
  assert.equal(prior?.outcome, 'loss');
  assert.equal(prior?.report, undefined);
  time += 3500;
  await drop(2);
  assert.equal((await load(peer)).status, 'paused');
  time += 240000;
  const before = await load(peer);
  const cancel = {
    ...cancelGame,
    gameId: id,
    actionId: randomUUID(),
    expectedVersion: before.version,
    waitingId: before.waiting!.id,
  };
  const replies = await Promise.all([send(peer, cancel), send(peer, cancel)]);
  assert.equal(replies.filter((r) => r.status === 'applied').length, 1);
  const final = await read();
  assert.equal(final.active_ms, '5500');
  assert.equal(final.status, 'cancelled');
  assert.equal((await results()).length, 4);
  const creator = await profileGames(pool, users[0]!.id);
  assert.deepEqual(creator.stats, { loss: 1, win: 0, cancelled: 0, total: 1, winRate: 0 });
  assert.equal(creator.games[0]!.created, true);
  assert.equal(creator.games[0]!.humans, 3);
  assert.equal(creator.games[0]!.bots, 1);
  const successor = await profileGames(pool, users[1]!.id);
  assert.equal(successor.games[0]!.created, false);
  assert.deepEqual(successor.stats, { loss: 0, win: 0, cancelled: 1, total: 1, winRate: null });
  const entry = await resolveEntry(pool, users[0]!.id);
  assert.equal(entry?.reason, 'Добровільна здача');
  const first = entry!.report!.rows[0]!;
  assert.equal(first.returned, true);
  assert.equal(first.stock, 270);
  assert.equal(first.shares['Мандри'], 1020);
  assert.equal(
    Object.values(first.shares).reduce((a, b) => a + b, 0),
    1020,
  );
  assert.deepEqual(first.positions, ['Мандри']);
  assert.deepEqual(first.tenders, ['США']);
  assert.equal(entry!.report!.rows.filter((r) => r.outcome === 'cancelled').length, 3);
  await pool.query("UPDATE profiles SET nickname='Інше ім’я' WHERE id=$1", [users[0]!.id]);
  assert.deepEqual(await resolveEntry(pool, users[0]!.id), entry);
});

test('DEV-20. Бот рухається й підтверджує результат на сервері без людського таймера', async (t) => {
  const { owner, ids, initial, edit, id } = await startSession(t, '020003', 1, 1);
  const bot = initial.participants.find((p) => p.bot)!.id;
  await edit((s) => {
    s.currentId = bot;
  });
  assert.equal(await games.tick(id), true);
  const moved = await load(owner);
  assert.equal(moved.session?.remainingMs, null);
  assert.equal(moved.turn?.movement?.dice.length, 1);
  assert.deepEqual(moved.turn?.allowed, []);
  for (let n = 0; n < 4 && (await load(owner)).turn?.phase === 'offer'; n++) {
    assert.equal(await games.tick(id), true);
  }
  assert.equal((await load(owner)).turn?.phase, 'result');
  assert.equal(await games.tick(id), true);
  assert.equal((await load(owner)).session?.currentId, ids[0]);
  assert.equal(await games.tick(id), false);
});
