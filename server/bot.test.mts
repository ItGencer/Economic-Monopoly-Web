import assert from 'node:assert/strict';
import { test } from 'node:test';
import { botAuction, botTurn, type Difficulty } from './bot.mts';
import { session } from './test-session.mts';
import type { Session } from './session.mts';
import { innerOffer, dealStep } from './inner.mts';
import { imageOffer } from './image.mts';
import { taxOffer, assessTax } from './tax.mts';
import { directorOffer, directorStop } from './director.mts';
import { auctionView, beginAuction, minimumBid, playAuction } from './auction.mts';
import { shareDraw } from './market.mts';
import { openOffer, playTurn, InvalidAction } from './turn.mts';

const levels = ['low', 'medium', 'high'] as const;
const intent = (s: Session, level: Difficulty) => botTurn(s, 'a', s.players['a']!, level);
function offer(s: Session, value: Parameters<typeof openOffer>[3]) {
  s.phase = 'cell';
  openOffer('active', s, 'a', value);
}
function choice(s: Session, level: Difficulty) {
  const action = intent(s, level);
  assert.equal(action.type, 'choose-option');
  return action;
}
function frequency(s: Session, option: string) {
  return levels.map((level) => {
    let count = 0;
    for (let i = 0; i < 200; i++) {
      s.pending!.id = 'step-' + i;
      if (choice(s, level).optionId === option) count++;
    }
    return count;
  });
}
function increasing(counts: number[]) {
  assert.ok(counts[0]! < counts[1]! && counts[1]! < counts[2]!, counts.join(','));
}
function land(cell: number) {
  const s = session();
  Object.assign(s.players['a']!, { circle: 'outer', hasReachedOuter: true, cell: cell - 2 });
  playTurn('active', s, 'a', intent(s, 'high'), () => 1);
  return s;
}

test('E07.10 / M01. Відтворюваність, частота угод, ризик і однакова втрата іміджу', () => {
  const s = session();
  offer(s, innerOffer(dealStep(0, () => 2)));
  increasing(frequency(s, 'accept'));
  for (const level of levels) {
    for (let i = 0; i < 200; i++) {
      s.pending!.id = 'step-' + i;
      if (choice(s, level).optionId === 'accept') break;
    }
    const action = choice(s, level);
    assert.equal(action.optionId, 'accept');
    const copy: Session = JSON.parse(JSON.stringify(s));
    assert.deepEqual(intent(copy, level), action);
    assert.throws(() => playTurn('paused', copy, 'a', action), InvalidAction);
    playTurn('active', copy, 'a', action, () => 3);
    assert.equal(copy.players['a']!.image, -1);
    assert.equal(copy.players['a']!.balanceCents, 2_000_000);
    assert.throws(() => playTurn('active', copy, 'a', action), InvalidAction);
  }
  offer(s, innerOffer({ kind: 'casino' }));
  increasing(frequency(s, 'accept'));
  offer(s, innerOffer({ kind: 'exit', receipt: { message: '', choice: 'deal' } }));
  s.players['a']!.balanceCents = 1;
  increasing(frequency(s, 'leave'));
});

test('F16. Зміна ставки завершується вибором парності, виплата та програш за спільними правилами', () => {
  for (const [i, level] of levels.entries()) {
    const s = session();
    offer(s, innerOffer({ kind: 'bet', stake: 100 }));
    const stake = [400, 1000, 2000][i]!;
    const action = intent(s, level);
    assert.deepEqual(action, { type: 'set-stake', stepId: s.pending!.id, stake });
    playTurn('active', s, 'a', action);
    const parity = choice(s, level);
    for (const die of [1, 2]) {
      const copy = structuredClone(s);
      playTurn('active', copy, 'a', parity, () => die);
      const won = (die === 2) === (parity.optionId === 'even');
      assert.equal(copy.players['a']!.balanceCents, 2_000_000 + stake * (won ? 200 : -100));
    }
  }
});

test('F18, F21–F23. Кількість, спільні ціни, недоступні картки, тендер і запас', () => {
  const s = land(5);
  increasing(frequency(s, 'buy-shares'));
  for (const level of levels) {
    const copy = structuredClone(s);
    for (let i = 0; i < 200; i++) {
      copy.pending!.id = 'step-' + i;
      if (choice(copy, level).optionId === 'buy-shares') break;
    }
    const buy = choice(copy, level);
    assert.ok(buy.quantity && buy.quantity <= 666);
    playTurn('active', copy, 'a', buy);
    assert.equal(copy.players['a']!.balanceCents, 2_000_000 - 3000 * buy.quantity);
    assert.equal(copy.players['a']!.shares['Мандри'], buy.quantity);
    const p = copy.players['a']!;
    p.image = 20;
    offer(
      copy,
      imageOffer(p, 'ad', () => 0),
    );
    assert.equal(choice(copy, level).optionId, 'decline');
    p.image = -1;
    p.balanceCents = 2_000_000;
    offer(
      copy,
      imageOffer(p, 'ad', () => 0),
    );
    playTurn('active', copy, 'a', choice(copy, level));
    assert.deepEqual([p.image, p.balanceCents], [2, 1_850_000]);
  }
  const t = session();
  const p = t.players['a']!;
  Object.assign(p, { circle: 'outer', hasReachedOuter: true, cell: 40 });
  playTurn('active', t, 'a', intent(t, 'high'), () => 1);
  assert.equal(t.pending?.market?.kind, 'tender');
  const normal = frequency(t, 'buy-tender');
  p.stock = 50_000;
  const stocked = frequency(t, 'buy-tender');
  assert.ok(stocked.every((n, i) => n < normal[i]!));
  p.stock = 0;
  playTurn('active', t, 'a', choice(t, 'high'));
  assert.deepEqual(p.tenders, ['Україна']);
  assert.equal(p.balanceCents, 1_980_000);
  p.stock = 230;
  p.balanceCents = 0;
  offer(t, {
    title: '',
    mandatory: true,
    market: { kind: 'client', index: 20, image: 0, limit: 230 },
    options: [{ id: 'sell-stock', label: '', enabled: true, result: '', effects: {} }],
  });
  for (const level of levels) assert.equal(choice(t, level).quantity, 230);
});

test('F12 / S04. Погашення боргу продажем відразу повертає на зовнішнє коло, другий продаж не зациклюється', () => {
  const s = session();
  const p = s.players['a']!;
  Object.assign(p, { hasReachedOuter: true, balanceCents: 0, debtCents: 4800 });
  p.shares['Мандри'] = 1100;
  s.bank['Мандри']!.freeShares = 900;
  playTurn('active', s, 'a', intent(s, 'medium'));
  assert.deepEqual(
    [p.circle, p.debtCents, p.shares['Мандри'], s.phase],
    ['outer', 0, 1098, 'result'],
  );
  s.phase = 'before-roll';
  playTurn('active', s, 'a', intent(s, 'low'));
  assert.equal(p.shares['Мандри'], 1020);
  assert.equal(intent(s, 'low').type, 'roll');
});

test('F24. Спільна межа 50/51 і штраф, після трьох спроб тільки сплата', () => {
  const s = session();
  const p = s.players['a']!;
  offer(s, taxOffer(assessTax(p)));
  increasing(frequency(s, 'evade'));
  for (const level of levels) {
    for (let i = 0; i < 200; i++) {
      s.pending!.id = 'step-' + i;
      if (choice(s, level).optionId === 'evade') break;
    }
    for (const roll of [50, 51]) {
      const copy = structuredClone(s);
      playTurn('active', copy, 'a', choice(copy, level), () => roll);
      assert.equal(copy.players['a']!.balanceCents, roll === 50 ? 2_000_000 : 920_000);
    }
  }
  p.taxAttemptsUsed = 3;
  offer(s, taxOffer(assessTax(p)));
  for (const level of levels) assert.equal(choice(s, level).optionId, 'pay');
});

test('F25 / F26. Вибір посади, відмова за 0% і різна готовність до фіналу за тих самих шансів', () => {
  const s = session(),
    p = s.players['a']!;
  p.image = 12;
  for (const company of ['Мандри', 'Вольт']) {
    p.shares[company] = 1020;
    s.bank[company]!.freeShares = 980;
  }
  offer(s, directorOffer(directorStop(s)!));
  for (const expected of ['select', 'confirm', 'roll']) {
    assert.equal(s.pending!.director?.kind, expected);
    playTurn('active', s, 'a', choice(s, 'medium'), () => 6);
  }
  assert.equal(s.phase, 'director-roll');
  for (const company of ['Мандри', 'Вольт'])
    Object.assign(s.bank[company]!, { directorId: 'a', index: 2 });
  offer(s, directorOffer(directorStop(s)!));
  assert.deepEqual(frequency(s, 'final'), [0, 0, 0]);
  for (const company of ['Мандри', 'Вольт']) s.bank[company]!.index = 5;
  offer(s, directorOffer(directorStop(s)!));
  increasing(frequency(s, 'final'));
});

test('F27–F29. Власний добір до 51%, ліміт балансу й незалежність від закритої суми', () => {
  const s = session();
  for (const [id, count] of [
    ['a', 990],
    ['b', 1010],
  ] as const)
    s.players[id]!.shares['Мандри'] = count;
  s.bank['Мандри']!.freeShares = 0;
  beginAuction(s, shareDraw(s, 'Мандри')!);
  for (const id of ['a', 'b'])
    playAuction(s, id, botAuction(auctionView(s.trade!, id), id, 0, 'low'), () =>
      id === 'a' ? 2 : 1,
    );
  const t = s.trade!;
  assert.equal(minimumBid(t, 'a'), 90_000);
  assert.equal(minimumBid(t, 'b'), 30_000);
  const bids = levels.map((level) => {
    const bid = botAuction(auctionView(t, 'a'), 'a', 200_000, level);
    assert.equal(bid.decision, 'bid');
    assert.equal(botAuction(auctionView(t, 'a'), 'a', 89_999, level).decision, 'pass');
    return bid.amountCents;
  });
  increasing(bids);
  playAuction(s, 'b', { type: 'auction', stepId: t.stepId, decision: 'bid', amountCents: 100_000 });
  const view = auctionView(t, 'a');
  assert.deepEqual(view.bids, {});
  assert.deepEqual(botAuction(view, 'a', 200_000, 'medium'), {
    type: 'auction',
    stepId: t.stepId,
    decision: 'bid',
    amountCents: bids[1],
  });
  playAuction(s, 'a', botAuction(view, 'a', 200_000, 'medium'));
  assert.equal(t.stage, 'raise');
  assert.equal(botAuction(auctionView(t, 'a'), 'a', 200_000, 'low').decision, 'pass');
  assert.equal(botAuction(auctionView(t, 'a'), 'a', 200_000, 'high').decision, 'bid');
});
