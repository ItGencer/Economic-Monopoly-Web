import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  beginAuction,
  playAuction,
  minimumBid,
  expireBids,
  auctionView,
  restoreDraw,
} from './auction.mts';
import { shareDraw } from './market.mts';
import { botAuction } from './bot.mts';
import { companies } from './room.mts';
import { InvalidAction, projectTurn, playTurn, nextTurn } from './turn.mts';
import { session } from './test-session.mts';
import type { Session } from './session.mts';

const company = 'Мандри';
const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
function control(...counts: number[]) {
  const s = session(ids.slice(0, counts.length));
  s.bank[company]!.freeShares = 0;
  counts.forEach((n, i) => (s.players[ids[i]!]!.shares[company] = n));
  s.cellResult = { id: 'original', choice: null, message: 'Зупинка' };
  s.extraTurn = true;
  beginAuction(s, shareDraw(s, company)!);
  return s;
}
const base = (s: Session) => ({ type: 'auction' as const, stepId: s.trade!.stepId });
function draw(s: Session, id: string, n: number) {
  playAuction(s, id, { ...base(s), decision: 'draw' }, () => n);
}
function rank(s: Session) {
  [...s.trade!.waiting].forEach((id, i) => draw(s, id, 20 - i));
}
function reply(s: Session, id: string, amountCents = 0) {
  playAuction(
    s,
    id,
    amountCents ? { ...base(s), decision: 'bid', amountCents } : { ...base(s), decision: 'pass' },
  );
}
function list(s: Session, id: string, quantity: number) {
  playAuction(s, id, { ...base(s), decision: 'list', quantity });
}
test('F27. Перекидають тільки рівні у власних групах. Чужий хід та повторний кидок закриті', () => {
  const s = control(800, 700, 300, 200);
  draw(s, 'a', 10);
  assert.throws(() => draw(s, 'a', 20), InvalidAction);
  assert.throws(() => draw(s, 'x', 20), InvalidAction);
  draw(s, 'b', 9);
  draw(s, 'c', 10);
  draw(s, 'd', 9);
  draw(s, 'c', 1);
  draw(s, 'a', 2);
  draw(s, 'd', 20);
  draw(s, 'b', 20);
  assert.deepEqual(s.trade!.waiting, ['b', 'd']);
  assert.throws(() => draw(s, 'a', 20), InvalidAction);
  draw(s, 'b', 1);
  draw(s, 'd', 15);
  assert.deepEqual(s.trade!.order, ['a', 'c', 'd', 'b']);
  assert.deepEqual(s.trade!.rolls['d'], [9, 20, 15]);
  assert.equal(s.trade!.remainingMs, 120000);
});
test('F28. 50/50, D20 після нічиєї, рівні ставки, повернення лідера в чергу та один розрахунок', () => {
  const s = control(1000, 1000);
  draw(s, 'a', 20);
  draw(s, 'b', 20);
  draw(s, 'a', 4);
  draw(s, 'b', 6);
  const old = base(s);
  assert.throws(() => reply(s, 'a', 59999), InvalidAction);
  assert.throws(() => reply(s, 'a', 2000001), InvalidAction);
  reply(s, 'a', 500000);
  assert.deepEqual(projectTurn('active', s, 'b')!.auction!.bids, {});
  assert.deepEqual(projectTurn('active', s, 'a')!.auction!.bids, { a: 500000 });
  reply(s, 'b', 500000);
  assert.equal(s.trade!.leader, 'b');
  assert.throws(() => playAuction(s, 'a', { ...old, decision: 'pass' }), InvalidAction);
  assert.throws(() => reply(s, 'b'), InvalidAction);
  assert.throws(() => reply(s, 'a', 502999), InvalidAction);
  reply(s, 'a', 503000);
  assert.deepEqual(s.trade!.waiting, ['b']);
  reply(s, 'b', 510002);
  reply(s, 'a');
  assert.equal(s.players['b']!.balanceCents, 1489998);
  assert.equal(s.players['a']!.balanceCents, 2382502);
  assert.equal(s.auctions![0]!.bankCents, 127500);
  assert.equal(s.phase, 'result');
  playTurn('active', s, 'a', { type: 'confirm-result', stepId: 'original' });
  assert.equal(s.currentId, 'a');
  assert.equal(s.bonusTurn, true);
});
test('F29. 800 / 700 / 500, найбільші остачі для акцій і компенсацій, включно з пасами', () => {
  const s = control(800, 700, 500);
  rank(s);
  assert.deepEqual(
    s.trade!.order.map((id) => minimumBid(s.trade!, id)),
    [660000, 960000, 1560000],
  );
  s.players['a']!.balanceCents = 5000000;
  reply(s, 'a', 5000000);
  reply(s, 'c');
  reply(s, 'b');
  const r = s.auctions![0]!;
  assert.deepEqual(
    r.transfers.map((t) => [t.id, t.quantity, t.paidCents]),
    [
      ['b', 128, 2181818],
      ['c', 92, 1568182],
    ],
  );
  assert.deepEqual(
    Object.values(s.players).map((p) => p.shares[company]),
    [1020, 572, 408],
  );
  assert.equal(r.bankCents, 1250000);
  assert.equal(s.players['a']!.balanceCents, 0);
});
test('F27 / F29. Точний добір однієї акції та пріоритет D20 за рівних остач', () => {
  const s = control(1019, 981);
  rank(s);
  assert.deepEqual(
    ['a', 'b'].map((id) => minimumBid(s.trade!, id)),
    [3000, 117000],
  );
  reply(s, 'a', 3000);
  reply(s, 'b');
  assert.equal(s.auctions![0]!.quantity, 1);
  const t = control(1019, 490, 490, 1);
  draw(t, 'a', 20);
  draw(t, 'c', 19);
  draw(t, 'b', 18);
  draw(t, 'd', 17);
  reply(t, 'a', 3001);
  expireBids(t);
  assert.deepEqual(
    t.auctions![0]!.transfers.map((i) => [i.id, i.quantity, i.paidCents]),
    [
      ['c', 1, 2251],
      ['b', 0, 0],
      ['d', 0, 0],
    ],
  );
});
test('F27. Загальний пас, брак коштів, наступна зупинка після поповнення запасу й відновлення DEV-24', () => {
  const s = control(1000, 1000);
  delete s.trade;
  restoreDraw(s);
  rank(s);
  const players = structuredClone(s.players);
  expireBids(s);
  assert.deepEqual(s.players, players);
  assert.equal(s.bank[company]!.retryAuction, true);
  playTurn('active', s, 'a', { type: 'confirm-result', stepId: 'original' });
  Object.assign(s.players['a']!, { cell: 2, circle: 'outer' });
  const dice = [1, 2];
  playTurn('active', s, 'a', { type: 'roll', stepId: s.rollId! }, () => dice.shift()!);
  assert.equal(s.shareDraw!.repeat, true);
  assert.equal(s.players['a']!.stock, 3000);
  assert.equal(s.phase, 'd20');
  rank(s);
  s.players['a']!.shares[company] = 999;
  assert.throws(() => reply(s, 'a', 60000), InvalidAction);
});
function series(free = 0) {
  const s = session([...ids]);
  companies.forEach((name, i) => {
    const id = ids[i]!;
    s.players[id]!.shares[name] = 1020;
    s.bank[name]!.freeShares = 980;
    s.players[id]!.balanceCents = 10000000;
  });
  Object.assign(s.bank[company]!, { directorId: 'a', index: 3, freeShares: free });
  s.players['a']!.positions = [company];
  s.players['b']!.shares[company] = 980 - free;
  s.currentId = 'f';
  nextTurn(s, 'a');
  rank(s);
  return s;
}
test('F30. Два лоти, вкладений добір, втрата посади, повторне використання D20 і новий раунд', () => {
  const s = series();
  const event = s.trade!.eventId;
  assert.throws(() => list(s, 'a', 19), InvalidAction);
  assert.throws(() => list(s, 'a', 1021), InvalidAction);
  list(s, 'a', 20);
  assert.throws(() => reply(s, 'a', 60000), InvalidAction);
  reply(s, 'b', 60000);
  expireBids(s);
  assert.equal(s.bank[company]!.directorId, null);
  assert.equal(s.bank[company]!.index, null);
  assert.deepEqual(s.players['a']!.positions, []);
  assert.equal(s.players['a']!.balanceCents, 10045000);
  assert.equal(s.phase, 'd20');
  assert.notEqual(s.trade!.eventId, event);
  rank(s);
  reply(s, 'a');
  reply(s, 'b', 60000);
  assert.equal(s.trade!.number, 2);
  assert.equal(s.trade!.company, 'Пульс');
  assert.equal(s.trade!.eventId, event);
  assert.deepEqual(s.trade!.order, ids);
  list(s, 'b', 25);
  reply(s, 'a', 100000);
  expireBids(s);
  assert.equal(s.auctions!.length, 3);
  assert.equal(s.round, 2);
  assert.equal(s.lastSeriesRound, 1);
  assert.equal(s.phase, 'before-roll');
  assert.equal(s.players['a']!.shares['Пульс'], 25);
  assert.equal(s.players['b']!.shares[company], 1020);
  assert.equal(s.players['b']!.balanceCents, 9955000);
});
test('F30. Два загальні паси, серія не повторюється до наступного раунду. Боти проходять усі кроки', () => {
  const s = series(980);
  const before = structuredClone(s.players);
  list(s, 'a', 20);
  expireBids(s);
  assert.equal(s.trade!.seller, 'b');
  list(s, 'b', 20);
  expireBids(s);
  assert.deepEqual(s.players, before);
  assert.equal(s.round, 2);
  assert.equal(s.phase, 'before-roll');
  nextTurn(s, 'a');
  for (let i = 0; i < 50 && s.trade; i++) {
    const actor = s.trade.waiting[0]!;
    playAuction(
      s,
      actor,
      botAuction(auctionView(s.trade, actor), actor, s.players[actor]!.balanceCents, 'medium'),
    );
  }
  assert.equal(s.round, 3);
  assert.equal(s.auctions!.length, 2);
  assert.ok(s.auctions!.every((r) => r.winner));
});
