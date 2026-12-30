import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { createServer } from 'node:http';
import express from 'express';
import type { GuestProfile } from '../src/contracts/profile.ts';
import { accessApi } from './access.mts';
import { transaction } from './db/postgres.mts';
import { pool } from './test-database.mts';

const server = createServer(
  express().use(
    '/api',
    accessApi(() => pool),
  ),
);
let base: string;
before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  base = 'http://127.0.0.1:' + address.port + '/api';
});
after(() => server.close());

function save(method: 'POST' | 'PATCH', nickname: unknown, cookie = '') {
  return fetch(base + '/profile', {
    method,
    headers: { cookie, 'Content-Type': 'application/json', 'X-EMW-Profile': '1' },
    body: JSON.stringify({ nickname }),
  });
}

async function create() {
  const response = await save('POST', '  Олена ');
  assert.equal(response.status, 201);
  const header = response.headers.get('set-cookie')!;
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) {
    assert.ok(header.split('; ').includes(flag));
  }
  const cookie = header.split(';')[0]!;
  const guest: GuestProfile = await response.json();
  assert.deepEqual(Object.keys(guest).sort(), ['id', 'nickname']);
  assert.equal(guest.nickname, 'Олена');
  return { guest, cookie };
}

test('E03 / E05. Однакові нікнейми мають окремі сесії та сталі ID', async () => {
  const a = await create();
  const b = await create();
  assert.notEqual(a.guest.id, b.guest.id);
  assert.ok(a.cookie !== b.cookie);
  assert.equal((await save('POST', 'Інша', a.cookie)).status, 409);
  const renamed = await save('PATCH', 'Ніка', a.cookie);
  const changed = { ...a.guest, nickname: 'Ніка' };
  assert.deepEqual(await renamed.json(), changed);
  for (const { cookie, guest } of [{ ...a, guest: changed }, b]) {
    const res = await fetch(base + '/profile', { headers: { cookie } });
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), guest);
  }
});

test('E05. Завантаження профілю поновлює строк чинної сесії', async () => {
  const { cookie, guest } = await create();
  await pool.query(
    "UPDATE guest_sessions SET expires_at=now()+interval '1 hour' WHERE profile_id=$1",
    [guest.id],
  );
  const response = await fetch(base + '/profile', { headers: { cookie } });
  assert.deepEqual(await response.json(), guest);
  assert.ok(response.headers.get('set-cookie')?.includes('Max-Age=2592000'));
  const result = await pool.query(
    "SELECT FROM guest_sessions WHERE profile_id=$1 AND expires_at > now()+interval '29 days'",
    [guest.id],
  );
  assert.equal(result.rowCount, 1);
});

test('E05. Видалена або прострочена cookie не відновлює профіль', async () => {
  const { cookie, guest } = await create();
  await pool.query('UPDATE guest_sessions SET expires_at=now() WHERE profile_id=$1', [guest.id]);
  for (const value of ['', cookie]) {
    const res = await fetch(base + '/profile?id=' + guest.id, { headers: { cookie: value } });
    assert.equal(await res.json(), null);
    assert.equal((await save('PATCH', 'Зміна', value)).status, 401);
  }
});

test('Сервер перевіряє нікнейм і відхиляє сторонній запит на зміну', async () => {
  for (const name of ['   ', null, 42, 'A\u0000B'])
    assert.equal((await save('POST', name)).status, 400);
  const res = await fetch(base + '/profile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nickname: 'Олена' }),
  });
  assert.equal(res.status, 403);
});

test('E05 / E06 / F03. Доступ за сесією учасника, адреса стала після перейменування', async () => {
  const owner = await create();
  const other = await create();
  const gameId = await transaction(pool, async (client) => {
    const {
      rows: [game],
    } = await client.query<{ id: string }>(
      `INSERT INTO games(code,created_by,creator_slug,owner_id,bot_difficulty,status,started_at)
       VALUES ('008251',$1,'olena',$1,'low','active',now()) RETURNING id`,
      [owner.guest.id],
    );
    await client.query('INSERT INTO game_participants(game_id,profile_id,seat) VALUES ($1,$2,1)', [
      game!.id,
      owner.guest.id,
    ]);
    return game!.id;
  });
  async function status(cookie: string, session = '008251-olena') {
    const res = await fetch(
      base + '/games/' + session + '/membership?profileId=' + owner.guest.id,
      { headers: { cookie } },
    );
    assert.ok(['', 'Not Found'].includes(await res.text()));
    return res.status;
  }
  assert.equal(await status(''), 404);
  assert.equal(await status(other.cookie), 404);
  assert.equal(await status(owner.cookie, '008251'), 404);
  assert.equal(await status(owner.cookie), 204);
  assert.equal((await save('PATCH', 'Nika', owner.cookie)).status, 200);
  assert.equal(await status(owner.cookie), 204);
  assert.equal(await status(owner.cookie, '008251-Nika'), 404);
  await pool.query('INSERT INTO game_participants(game_id,profile_id,seat) VALUES ($1,$2,2)', [
    gameId,
    other.guest.id,
  ]);
  assert.equal(await status(other.cookie), 204);
  await pool.query('UPDATE game_participants SET eliminated_at=now() WHERE profile_id=$1', [
    other.guest.id,
  ]);
  assert.equal(await status(other.cookie), 404);
  await pool.query("UPDATE games SET status='finished',ended_at=now() WHERE id=$1", [gameId]);
  assert.equal(await status(owner.cookie), 404);
});
