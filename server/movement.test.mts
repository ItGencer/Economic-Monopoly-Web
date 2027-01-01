import assert from 'node:assert/strict';
import { test } from 'node:test';
import { playTurn, InvalidAction, projectTurn, finishClientSale } from './turn.mts';
import { session } from './test-session.mts';
import { clientStop, settleClient, shareDraw } from './market.mts';
import { markets } from '../src/contracts/board.mts';
import { expireTurn, type Session } from './session.mts';
import { companies } from './room.mts';
import { dealStep } from './inner.mts';
import { canExit, credit, debit, portionCents } from './accounting.mts';
import { imageOffer } from './image.mts';

function roll(state: Session, ...dice: number[]) {
  playTurn('active', state, state.currentId, { type: 'roll', stepId: state.rollId! }, () => {
    const n = dice.shift();
    assert.ok(n);
    return n;
  });
  assert.equal(dice.length, 0);
  const type = state.movement!.cellType;
  const offer =
    (type === 'director' && !!state.pending?.director) ||
    (type === 'company' && !!state.pending?.market) ||
    (type === 'tender' && !!state.pending?.market) ||
    (type === 'client' && state.players[state.currentId]!.stock > 0) ||
    ['deal', 'casino', 'image', 'ad'].includes(type) ||
    (type === 'tax' && state.players[state.currentId]!.balanceCents >= 3) ||
    (type === 'bank' && canExit(state.players[state.currentId]!));
  assert.equal(state.phase, offer ? 'offer' : 'result');
  return state.movement!;
}
function confirm(state: Session) {
  if (state.phase === 'offer') {
    playTurn('active', state, state.currentId, {
      type: 'choose-option',
      stepId: state.pending!.id,
      optionId: state.pending!.tax ? 'pay' : 'decline',
    });
  }
  playTurn('active', state, state.currentId, {
    type: 'confirm-result',
    stepId: state.cellResult!.id,
  });
}

function choose(state: Session, optionId: string, die = 6) {
  playTurn(
    'active',
    state,
    state.currentId,
    { type: 'choose-option', stepId: state.pending!.id, optionId },
    () => die,
  );
}
function deal(s: Session, index = 5, amountCents = 100000) {
  const p = s.players[s.currentId]!;
  p.cell = 1;
  roll(s, 1);
  const step = s.pending!.inner!;
  assert.equal(step.kind, 'deal');
  const values = [amountCents / 10000 - 5, index - 2];
  s.pending!.inner = dealStep(p.image, () => values.shift()!);
}
function casino(s: Session) {
  const player = s.players[s.currentId]!;
  player.cell = 12;
  roll(s, 1);
  choose(s, 'accept');
  assert.deepEqual(s.pending!.inner, { kind: 'bet', stake: 100 });
  playTurn('active', s, s.currentId, { type: 'set-stake', stepId: s.pending!.id, stake: 500 });
}

test('F15. 16 незалежних сум, 9 індексів та крайні шанси', () => {
  const pairs = new Set<string>();
  for (let i = 0; i < 16; i++)
    for (let j = 0; j < 9; j++) {
      const bounds: number[] = [];
      const step = dealStep(-1, (n) => {
        bounds.push(n);
        return n === 16 ? i : j;
      });
      assert.equal(step.kind, 'deal');
      assert.deepEqual(bounds, [16, 9]);
      assert.equal(step.deal.amountCents, 50000 + i * 10000);
      assert.equal(step.deal.index, j + 2);
      assert.equal(step.deal.minimum, j + 3);
      assert.equal(step.deal.winningFaces, Math.max(0, 4 - j));
      pairs.add(JSON.stringify(step.deal));
    }
  assert.equal(pairs.size, 144);
  const sure = dealStep(20, () => 0);
  assert.equal(sure.kind, 'deal');
  assert.equal(sure.deal.winningFaces, 6);
});

test('F15. Start із боргом, відмова, зрив і рівність за від’ємного іміджу', () => {
  for (const scenario of ['start', 'decline', 'failure', 'equal']) {
    const s = session(),
      p = s.players['a']!;
    Object.assign(p, {
      image: -1,
      successfulDeals: 3,
      debtCents: 55000,
      balanceCents: 0,
      cell: 18,
    });
    if (scenario === 'start') roll(s, 1);
    else {
      deal(s);
      choose(s, scenario === 'decline' ? 'decline' : 'accept', scenario === 'failure' ? 5 : 6);
    }
    assert.equal(p.image, scenario === 'failure' ? -2 : -1);
    assert.equal(p.successfulDeals, scenario === 'equal' ? 4 : 3);
    assert.equal(p.debtCents, scenario === 'equal' ? 0 : 55000);
    assert.equal(p.balanceCents, scenario === 'equal' ? 45000 : 0);
    assert.equal(s.phase, 'result');
  }
});

test('F20. П’ята угода, неповне, точне та надлишкове погашення, збереження 5/5', () => {
  for (const debtCents of [150000, 100000, 55000]) {
    const s = session(),
      p = s.players['a']!;
    Object.assign(p, { successfulDeals: 4, debtCents, balanceCents: 0 });
    deal(s);
    choose(s, 'accept');
    assert.equal(p.successfulDeals, 5);
    assert.equal(p.balanceCents, Math.max(0, 100000 - debtCents));
    assert.equal(p.debtCents, Math.max(0, debtCents - 100000));
    assert.equal(s.phase, debtCents === 55000 ? 'offer' : 'result');
    if (debtCents >= 100000) {
      assert.match(s.cellResult!.message, /5\/5/);
      confirm(s);
      roll(s, 3);
      confirm(s);
      casino(s);
      choose(s, 'even', 4);
    }
    assert.equal(s.pending!.inner?.kind, 'exit');
    assert.equal(p.successfulDeals, 5);
    const balance = p.balanceCents;
    choose(s, 'stay');
    assert.equal(p.successfulDeals, 0);
    assert.equal(p.circle, 'inner');
    assert.equal(p.balanceCents, balance);
    assert.equal(p.image, 0);
  }
  const p = session().players['a']!;
  p.successfulDeals = 5;
  p.debtCents = 1;
  assert.equal(canExit(p), false);
});

test('F16. Згода без списання, обидві парності, 20 ставок і відхилення підміни', () => {
  for (const parity of ['even', 'odd'])
    for (let die = 1; die <= 6; die++) {
      const s = session(),
        p = s.players['a']!;
      Object.assign(p, { balanceCents: 20000, debtCents: 55000 });
      casino(s);
      assert.equal(p.balanceCents, 20000);
      assert.equal(p.debtCents, 55000);
      for (const stake of [0, -100, 101, 100.5, 2100]) {
        assert.throws(
          () => playTurn('active', s, 'a', { type: 'set-stake', stake, stepId: s.pending!.id }),
          InvalidAction,
        );
      }
      choose(s, parity, die);
      const won = (die % 2 === 0) === (parity === 'even');
      assert.equal(p.debtCents, won ? 0 : 85000);
      assert.equal(p.balanceCents, won ? 65000 : 0);
      assert.equal(p.cell, 13);
      assert.equal(p.circle, 'inner');
    }
  const s = session();
  s.players['a']!.cell = 12;
  roll(s, 1);
  choose(s, 'decline');
  assert.equal(s.players['a']!.balanceCents, 2000000);
  assert.equal(s.phase, 'result');
});

test('S04. Перехід без картки, 2D6, автоматичне повернення після погашення без надлишку', () => {
  const s = session(),
    p = s.players['a']!;
  p.successfulDeals = 4;
  deal(s);
  choose(s, 'accept');
  choose(s, 'leave');
  assert.equal(p.hasReachedOuter, true);
  assert.equal(p.cell, 1);
  assert.equal(p.circle, 'outer');
  assert.equal(s.phase, 'result');
  confirm(s);
  roll(s, 3);
  confirm(s);
  assert.equal(roll(s, 1, 2).from, 1);
  const repeat = session(),
    q = repeat.players['a']!;
  Object.assign(q, { hasReachedOuter: true, debtCents: 100000, balanceCents: 0 });
  deal(repeat);
  choose(repeat, 'accept');
  assert.equal(q.successfulDeals, 0);
  assert.equal(q.balanceCents, 0);
  assert.equal(q.cell, 1);
  assert.equal(q.circle, 'outer');
  assert.equal(repeat.phase, 'result');
});

test('F07. Тайм-аут закриває обов’язкові кроки казино й переходу без зависання', () => {
  const s = session(),
    p = s.players['a']!;
  p.cell = 12;
  p.successfulDeals = 5;
  p.balanceCents = 0;
  roll(s, 1);
  expireTurn(s, () => 0);
  assert.equal(s.currentId, 'b');
  assert.ok(
    (p.balanceCents === 20000 && p.circle === 'outer') ||
      (p.debtCents === 10000 && p.circle === 'inner'),
  );
});

test('E07.8 / F19. Округлення складових, половина сотої і точне списання штрафу', () => {
  assert.equal(portionCents(10125, 1, 10), 1013);
  assert.equal(portionCents(5000, 79, 100), 3950);
  const p = session().players['a']!;
  p.balanceCents = 100002;
  const tax = [20, 5, 2].reduce((total, n) => total + portionCents(p.balanceCents, n, 100), 0);
  assert.equal(tax, 27000);
  debit(p, tax * 5);
  assert.deepEqual([p.balanceCents, p.debtCents], [0, 34998]);
  assert.throws(() => debit(p, -1), RangeError);
  assert.throws(() => credit(p, 0.5), RangeError);
  assert.throws(() => credit(p, Number.MAX_SAFE_INTEGER + 1), RangeError);
});

function chanceRoll(s: Session, value: number, photoIndex = 0) {
  const draws = [photoIndex, value > 0 ? 0 : 1, Math.abs(value) / 500 - 1];
  const bounds: number[] = [];
  playTurn(
    'active',
    s,
    s.currentId,
    { type: 'roll', stepId: s.rollId! },
    () => (s.players[s.currentId]!.circle === 'inner' ? 2 : 1),
    (limit) => {
      bounds.push(limit);
      return draws.shift()!;
    },
  );
  const view = projectTurn('active', s, s.currentId)!;
  assert.deepEqual(bounds.slice(1), [2, 20]);
  assert.equal(view.card!.amountCents, value * 100);
  assert.equal(view.card!.applied, true);
  assert.equal(view.card!.category, value > 0 ? 'positive' : 'negative');
  return { card: view.card!, limit: bounds[0]!, view };
}

test('F17. Спільна колода переживає зміну гравця й відновлення. На межі немає повтору', () => {
  let s = session();
  const texts = new Set<string>();
  let last = 0;
  for (const sign of [1, -1]) {
    const photos = new Set<number>();
    for (let i = 0; i < 20; i++) {
      const actor = s.currentId;
      const p = s.players[actor]!;
      Object.assign(p, { cell: 1, balanceCents: 2_000_000 });
      const { card, limit } = chanceRoll(s, sign * (i + 1) * 500, i === 0 && last ? 18 : 0);
      assert.equal(limit, i === 0 && last ? 19 : 20 - i);
      assert.notEqual(card.photo, last);
      assert.equal(s.chanceDeck!.remaining.length, 19 - i);
      assert.equal(s.chanceDeck!.lastPhoto, card.photo);
      assert.ok(card.photo >= 1 && card.photo <= 20);
      photos.add(card.photo);
      texts.add(card.text);
      last = card.photo;
      confirm(s);
      assert.notEqual(s.currentId, actor);
      s = JSON.parse(JSON.stringify(s));
    }
    assert.equal(photos.size, 20);
  }
  assert.equal(texts.size, 40);
  assert.equal(chanceRoll(session(), 500).limit, 20);
});

test('E07.5 / F19. Дев’ять прикладів, сума зі знаком та незмінні негрошові активи', () => {
  for (const [balance, debt, value, after, remaining] of [
    [3000, 0, 2000, 5000, 0],
    [3000, 0, -1000, 2000, 0],
    [3000, 0, -3000, 0, 0],
    [3000, 0, -4500, 0, 1500],
    [0, 2000, 1500, 0, 500],
    [0, 2000, 2000, 0, 0],
    [0, 2000, 3000, 1000, 0],
    [0, 2000, -1500, 0, 3500],
    [500, 2000, -1500, 500, 3500],
  ] as const) {
    const s = session(),
      p = s.players['a']!;
    Object.assign(p, {
      balanceCents: balance * 100,
      debtCents: debt * 100,
      stock: 71,
      image: 4,
      shares: { Байт: 37 },
    });
    const expected = {
      ...structuredClone(p),
      cell: 3,
      balanceCents: after * 100,
      debtCents: remaining * 100,
    };
    const stepId = s.rollId!;
    const { card, view } = chanceRoll(s, value);
    assert.match(card.text, value > 0 ? /Друг повернув/ : /Партнер нагадав/);
    assert.equal(view.allowed.length, 1);
    assert.equal(projectTurn('active', s, 'b')!.card, undefined);
    assert.throws(() => playTurn('active', s, 'a', { type: 'roll', stepId }), InvalidAction);
    confirm(s);
    assert.deepEqual(p, expected);
    assert.equal(s.chanceDeck!.remaining.length, 19);
  }
});

test('F17 / S04. Вихід після події, автоматичне повернення, дубль з нестачею та тайм-аут', () => {
  const s = session(),
    p = s.players['a']!;
  Object.assign(p, { successfulDeals: 5, balanceCents: 0, debtCents: 49999 });
  const { card, view } = chanceRoll(s, 500);
  assert.equal(view.firstExit, true);
  choose(s, 'leave');
  assert.deepEqual(s.cellResult!.card, card);
  assert.equal(p.balanceCents, 1);
  confirm(s);
  Object.assign(s.players['b']!, { hasReachedOuter: true, balanceCents: 0, debtCents: 50000 });
  chanceRoll(s, 500);
  assert.equal(s.players['b']!.circle, 'outer');
  assert.equal(s.players['b']!.balanceCents, 0);
  confirm(s);
  chanceRoll(s, -500);
  assert.deepEqual([p.circle, p.cell, p.debtCents], ['inner', 1, 49999]);
  confirm(s);
  assert.equal(s.bonusTurn, true);
  chanceRoll(s, -500);
  expireTurn(s);
  assert.equal(p.debtCents, 99999);
  assert.equal(s.chanceDeck!.remaining.length, 16);
  assert.equal(s.currentId, 'b');
});

test('F17. Банк списує доступні кошти навіть за боргу, негативна подія має виняток', () => {
  const s = session(),
    p = s.players['a']!;
  Object.assign(p, { image: -1, balanceCents: 55000, debtCents: 200000 });
  roll(s, 3);
  assert.deepEqual([p.balanceCents, p.debtCents, p.cell], [0, 245000, 4]);
  p.balanceCents = 50000;
  p.debtCents = 200000;
  debit(p, 150000, 'chance');
  assert.deepEqual([p.balanceCents, p.debtCents], [50000, 350000]);
  p.debtCents = 0;
  debit(p, 150000, 'chance');
  assert.deepEqual([p.balanceCents, p.debtCents], [0, 100000]);
});

test('F17 / F20. Банк, збереження 5/5, вибір і автоматичний вихід навіть без залишку', () => {
  for (const repeat of [false, true])
    for (const debt of [100001, 100000, 55000]) {
      const s = session(),
        p = s.players['a']!;
      Object.assign(p, {
        image: 1,
        hasReachedOuter: repeat,
        successfulDeals: repeat ? 0 : 5,
        balanceCents: 0,
        debtCents: debt,
      });
      roll(s, 3);
      assert.deepEqual(
        [p.balanceCents, p.debtCents],
        [Math.max(0, 100000 - debt), Math.max(0, debt - 100000)],
      );
      if (repeat && debt <= 100000) {
        assert.deepEqual([p.circle, p.cell, s.phase], ['outer', 1, 'result']);
        assert.match(s.cellResult!.message, /автоматично/);
      } else if (!repeat && debt < 100000) {
        assert.equal(s.pending?.inner?.kind, 'exit');
        choose(s, 'leave');
        assert.deepEqual([p.circle, p.cell, s.phase], ['outer', 1, 'result']);
      } else {
        assert.deepEqual([p.circle, p.cell, s.phase], ['inner', 4, 'result']);
        if (!repeat) assert.match(s.cellResult!.message, /5\/5/);
      }
      confirm(s);
      assert.equal(s.currentId, 'b');
    }
  const s = session();
  const other = s.players['b']!;
  Object.assign(other, { image: 20, hasReachedOuter: true, balanceCents: 0, debtCents: 50000 });
  credit(other, 50000);
  assert.deepEqual(
    [other.circle, other.cell, s.currentId, s.phase],
    ['outer', 1, 'a', 'before-roll'],
  );
  for (const image of [0, 20]) {
    const game = session(),
      p = game.players['a']!;
    Object.assign(p, { image, balanceCents: 123 });
    roll(game, 3);
    assert.equal(p.balanceCents, 123 + image * 100000);
  }
});

test('S04 / F31. Рівно до нуля або нестача однієї сотої на дублі. Далі 2D6 або 1D6', () => {
  for (const shortage of [0, 1])
    for (const timeout of [false, true]) {
      const s = session(),
        p = s.players['a']!;
      Object.assign(p, {
        circle: 'outer',
        hasReachedOuter: true,
        cell: 2,
        image: -1,
        balanceCents: 100000 - shortage,
      });
      roll(s, 1, 1);
      assert.deepEqual(
        [p.balanceCents, p.debtCents, p.circle, p.cell],
        [0, shortage, shortage ? 'inner' : 'outer', shortage ? 1 : 4],
      );
      assert.equal(s.phase, 'result');
      if (timeout) {
        expireTurn(s);
        assert.equal(s.currentId, 'b');
      } else {
        confirm(s);
        assert.equal(s.currentId, 'a');
        assert.equal(s.bonusTurn, true);
        assert.equal(roll(s, ...(shortage ? [1] : [1, 2])).dice.length, shortage ? 1 : 2);
      }
    }
});

test('F18. Незалежні прирости й ціни, повна оплата за від’ємного іміджу, межа +20', () => {
  for (const [image, n] of [
    [-3, 10],
    [10, 10],
    [15, 5],
    [18, 2],
    [19, 1],
    [20, 1],
  ] as const) {
    const p = session().players['a']!;
    p.image = image;
    for (let i = 0; i < n; i++)
      for (let k = 0; k < 20; k++) {
        const draws = [i, k],
          limits: number[] = [];
        const item = imageOffer(p, 'image', (limit) => {
          limits.push(limit);
          return draws.shift()!;
        }).options[0]!;
        assert.deepEqual(limits, [n, 20]);
        assert.ok('purchase' in item);
        assert.deepEqual(item.purchase, { gain: i + 1, priceCents: (k + 1) * 50000 });
        assert.equal(item.enabled, image < 20);
      }
  }
  const s = session(),
    p = s.players['a']!;
  Object.assign(p, { image: -3, balanceCents: 800000 });
  roll(s, 5);
  const draws = [4, 7];
  Object.assign(
    s.pending!,
    imageOffer(p, 'image', () => draws.shift()!),
  );
  choose(s, 'image-5');
  assert.deepEqual([p.balanceCents, p.image, p.debtCents], [400000, 2, 0]);
  assert.throws(() => choose(s, 'image-5'), InvalidAction);
});

test('F18. Три різні пропозиції реклами, оплата однієї до нуля без боргу й відмова', () => {
  for (const decline of [false, true]) {
    const s = session(),
      p = s.players['a']!;
    Object.assign(p, { circle: 'outer', cell: 10, image: -4, balanceCents: 150000 });
    roll(s, 1, 2);
    const draws = [0, 1, 2];
    Object.assign(
      s.pending!,
      imageOffer(p, 'ad', () => draws.shift()!),
    );
    const view = projectTurn('active', s, 'a')!;
    assert.equal(view.allowed.length, 3);
    assert.equal(view.blocked?.[0]?.reason, 'Бракує коштів');
    assert.throws(() => choose(s, 'image-5'), InvalidAction);
    choose(s, decline ? 'decline' : 'image-3');
    assert.throws(() => choose(s, 'image-1'), InvalidAction);
    assert.deepEqual(
      [p.balanceCents, p.image, p.debtCents],
      decline ? [150000, -4, 0] : [0, -1, 0],
    );
  }
});

test('F18 / F07. За +20 видно всі пропозиції, лише відмова доступна навіть за тайм-ауту', () => {
  for (const [circle, cell, count] of [
    ['inner', 1, 1],
    ['outer', 38, 1],
    ['outer', 10, 3],
  ] as const) {
    const s = session(),
      p = s.players['a']!;
    Object.assign(p, { circle, cell, image: 20 });
    roll(s, ...(circle === 'inner' ? [5] : [1, 2]));
    const view = projectTurn('active', s, 'a')!;
    assert.equal(view.blocked?.length, count);
    assert.equal(view.allowed.length, 1);
    if (count === 1) assert.equal(s.pending!.options[0]!.purchase!.gain, 1);
    assert.throws(() => choose(s, s.pending!.options[0]!.id), InvalidAction);
    expireTurn(s, () => assert.fail('Є лише відмова'));
    assert.deepEqual([p.balanceCents, p.image, s.currentId], [2000000, 20, 'b']);
  }
});

function outerStop(cell: number) {
  const s = session(),
    p = s.players['a']!;
  Object.assign(p, { circle: 'outer', cell: cell === 2 ? 39 : cell - 3, hasReachedOuter: true });
  return { s, p };
}
function order(s: Session, optionId: string, quantity: number, die = 15) {
  playTurn(
    'active',
    s,
    'a',
    { type: 'choose-option', optionId, quantity, stepId: s.pending!.id },
    () => die,
  );
}
test('F21. Ціни E07.1 і нарахування на пакет до докупівлі, ліміт та відмова', () => {
  const prices = Object.fromEntries(
    Object.values(markets)
      .filter((row) => !row[3])
      .map(([name, price]) => [name, price]),
  );
  assert.deepEqual(prices, { Мандри: 30, Пульс: 30, Вольт: 40, Кадр: 40, Висота: 50, Байт: 50 });
  for (const decline of [false, true]) {
    const { s, p } = outerStop(5);
    p.shares['Мандри'] = 603;
    p.stock = 540;
    p.balanceCents = 420000;
    s.players['b']!.shares['Мандри'] = 1297;
    const bank = s.bank['Мандри']!;
    bank.freeShares = 100;
    roll(s, 1, 2);
    assert.deepEqual(s.pending?.market, {
      kind: 'company',
      name: 'Мандри',
      held: 603,
      price: 30,
      stock: 2349,
      stockAdded: 1809,
      affordable: 140,
      free: 100,
      limit: 100,
      balanceCents: 420000,
    });
    for (const bad of [-1, 0, 1.2, 101])
      assert.throws(() => order(s, 'buy-shares', bad), InvalidAction);
    assert.throws(() => choose(s, 'buy-shares'), InvalidAction);
    if (decline) choose(s, 'decline');
    else order(s, 'buy-shares', 80);
    assert.equal(p.stock, 2349);
    assert.deepEqual(
      [p.shares['Мандри'], bank.freeShares, p.balanceCents],
      decline ? [603, 100, 420000] : [683, 20, 180000],
    );
    assert.equal(bank.freeShares + p.shares['Мандри'] + 1297, 2000);
    assert.throws(() => order(s, 'buy-shares', 1), InvalidAction);
  }
});

test('F21 / F27. 50/50 запускає D20 навіть без коштів, повтор після пасу потребує мінімуму', () => {
  const { s, p } = outerStop(5);
  p.shares['Мандри'] = 999;
  p.balanceCents = 3000;
  Object.assign(s.players['b']!, { shares: { Мандри: 1000 }, balanceCents: 0 });
  const bank = s.bank['Мандри']!;
  bank.freeShares = 1;
  roll(s, 1, 2);
  order(s, 'buy-shares', 1);
  assert.equal(s.phase, 'd20');
  assert.deepEqual(s.shareDraw?.holders, [
    { id: 'a', count: 1000 },
    { id: 'b', count: 1000 },
  ]);
  assert.equal(projectTurn('active', s, 'b')?.shareDraw?.company, 'Мандри');
  assert.equal(p.balanceCents, 0);
  assert.equal(bank.freeShares, 0);
  bank.retryAuction = true;
  assert.equal(shareDraw(s, 'Мандри'), undefined);
  p.balanceCents = 60000;
  assert.equal(shareDraw(s, 'Мандри')?.repeat, true);
  p.shares['Мандри'] = 1020;
  s.players['b']!.shares['Мандри'] = 980;
  assert.equal(shareDraw(s, 'Мандри'), undefined);
  assert.equal(bank.retryAuction, undefined);
});

test('F12. Кілька продажів до кидка, втрата посади тільки нижче 51%, повтор і продаж усіх', () => {
  const { s, p } = outerStop(5);
  p.shares['Вольт'] = 1021;
  p.positions = ['Вольт'];
  const bank = s.bank['Вольт']!;
  Object.assign(bank, { freeShares: 979, directorId: 'a', index: 3 });
  const sell = (quantity: number, stepId = s.rollId!) =>
    playTurn('active', s, 'a', { type: 'sell-shares', company: 'Вольт', quantity, stepId });
  const id = s.rollId!;
  for (const bad of [-1, 0, 2.1, 1022]) assert.throws(() => sell(bad), InvalidAction);
  sell(1);
  assert.deepEqual([p.shares['Вольт'], bank.directorId, bank.index], [1020, 'a', 3]);
  assert.throws(() => sell(1, id), InvalidAction);
  sell(1);
  assert.deepEqual(
    [p.shares['Вольт'], bank.directorId, bank.index, p.positions],
    [1019, null, null, []],
  );
  sell(1019);
  assert.deepEqual(
    [p.balanceCents, bank.freeShares, p.shares['Вольт']],
    [2000000 + 1021 * 3200, 2000, 0],
  );
  assert.throws(() => sell(1), InvalidAction);
  roll(s, 1, 2);
  assert.throws(() => sell(1), InvalidAction);
});

test('F12 / F20. Викуп погашає борг до кидка та завершує хід без руху', () => {
  const s = session(),
    p = s.players['a']!;
  Object.assign(p, {
    shares: { Пульс: 80 },
    balanceCents: 0,
    debtCents: 3000,
    hasReachedOuter: true,
  });
  s.bank['Пульс']!.freeShares = 1920;
  playTurn('active', s, 'a', {
    type: 'sell-shares',
    stepId: s.rollId!,
    company: 'Пульс',
    quantity: 2,
  });
  assert.deepEqual(
    [p.shares['Пульс'], p.balanceCents, p.debtCents, p.circle, p.cell, s.phase, s.movement],
    [78, 1800, 0, 'outer', 1, 'result', undefined],
  );
  confirm(s);
  assert.equal(s.currentId, 'b');
});

test('F22. Тендер без нарахування при купівлі, відмова, нестача й обов’язковий платіж', () => {
  for (const mode of ['buy', 'decline', 'poor']) {
    const { s, p } = outerStop(2);
    p.balanceCents = mode === 'poor' ? 19999 : 20000;
    roll(s, 1, 2);
    if (mode !== 'poor') choose(s, mode === 'buy' ? 'buy-tender' : 'decline');
    assert.deepEqual(p.tenders, mode === 'buy' ? ['Україна'] : []);
    assert.equal(p.balanceCents, mode === 'buy' ? 0 : mode === 'poor' ? 19999 : 20000);
    assert.equal(p.stock, 0);
  }
  for (const balance of [40000, 55000])
    for (const debt of [40000, 55000, 60000]) {
      const { s, p } = outerStop(9),
        b = s.players['b']!;
      p.balanceCents = balance;
      Object.assign(b, {
        tenders: ['US'],
        debtCents: debt,
        balanceCents: 0,
        hasReachedOuter: true,
      });
      roll(s, 1, 2);
      assert.deepEqual(
        [p.balanceCents, p.debtCents, p.circle, p.stock],
        [0, 55000 - balance, balance < 55000 ? 'inner' : 'outer', 0],
      );
      assert.deepEqual(
        [b.balanceCents, b.debtCents, b.circle, b.stock],
        [Math.max(0, 55000 - debt), Math.max(0, debt - 55000), debt > 55000 ? 'inner' : 'outer', 0],
      );
      assert.equal(s.currentId, 'a');
      confirm(s);
      assert.equal(b.balanceCents, Math.max(0, 55000 - debt));
    }
});

test('F23. Підтверджений обсяг, фіксація першого D20, приклади А, Б, В і знижки до повних сотень', () => {
  for (const [image, index, die, bank, qty, expected] of [
    [4, 20, 10, 15, 25000, 1975000],
    [5, 5, 10, 10, 25000, 2500000],
    [20, 15, 15, 10, 25000, 2750000],
    [20, 5, 20, 1, 25000, 3350000],
    [-454, 5, 1, 1, 45000, 1845000],
    [-195, 5, 1, 1, 50, 5000],
    [4, 20, 10, 15, 50, 3950],
  ] as const) {
    const { s, p } = outerStop(7);
    p.image = image;
    p.stock = 45000;
    p.balanceCents = 0;
    roll(s, 1, 2);
    s.pending!.market = clientStop(p, () => index);
    for (const bad of [0, 1.5, 45001])
      assert.throws(() => order(s, 'sell-stock', bad), InvalidAction);
    order(s, 'sell-stock', qty, die);
    assert.equal(s.phase, 'client-roll');
    assert.equal(s.clientRoll?.playerDie, die);
    assert.throws(() => choose(s, 'decline'), InvalidAction);
    assert.equal(p.stock, 45000);
    const restored: Session = structuredClone(s);
    finishClientSale(restored, () => bank);
    const result = restored.players['a']!;
    assert.deepEqual([result.balanceCents, result.stock], [expected, 45000 - qty]);
    assert.throws(() => finishClientSale(restored), InvalidAction);
    assert.equal(restored.extraTurn, false);
  }
});

test('F23. Без запасу та за відмови немає кидків, кошти не змінюються', () => {
  for (const stock of [0, 20]) {
    const { s, p } = outerStop(7);
    p.stock = stock;
    roll(s, 1, 2);
    if (stock) choose(s, 'decline');
    assert.deepEqual(
      [p.balanceCents, p.stock, s.clientRoll, s.phase],
      [2000000, stock, undefined, 'result'],
    );
  }
});

function taxStop(taxAttemptsUsed: number, balanceCents = 2_000_000, cell = 6) {
  const s = session(),
    p = s.players['a']!;
  Object.assign(p, {
    circle: 'outer',
    hasReachedOuter: true,
    cell: cell - 4,
    image: -10,
    stock: 1000,
    shares: { Байт: 500 },
    tenders: ['UA'],
    balanceCents,
    taxAttemptsUsed,
  });
  roll(s, 2, 2);
  assert.equal(p.cell, cell);
  return { s, p };
}

test('F24. №06 та №33, спільна база без активів, округлення трьох сум і добровільна сплата', () => {
  for (const used of [0, 1, 2, 3]) {
    const { s, p } = taxStop(used, 100002, used % 2 ? 33 : 6);
    const tax = s.pending!.tax!;
    assert.deepEqual(
      [tax.vatCents, tax.militaryCents, tax.socialCents, tax.totalCents, tax.afterPaymentCents],
      [20000, 5000, 2000, 27000, 73002],
    );
    assert.equal(p.balanceCents, 100002);
    assert.equal(s.pending!.options.length, used === 3 ? 1 : 2);
    if (used === 3) assert.throws(() => choose(s, 'evade'), InvalidAction);
    playTurn(
      'active',
      s,
      'a',
      { type: 'choose-option', stepId: s.pending!.id, optionId: 'pay' },
      () => assert.fail('Сплата без розіграшу'),
    );
    assert.deepEqual(
      [p.balanceCents, p.debtCents, p.taxAttemptsUsed, p.stock, p.image],
      [73002, 0, 0, 1000, -10],
    );
    assert.equal(s.cellResult?.taxResult?.roll, null);
    assert.throws(() => choose(s, 'pay'), InvalidAction);
  }
  const { s } = taxStop(1, 10);
  assert.equal(s.pending?.tax?.totalCents, 3);
  const fine = taxStop(1, 100002);
  choose(fine.s, 'evade', 26);
  assert.deepEqual([fine.p.balanceCents, fine.p.debtCents], [0, 34998]);
});

test('F24. Нульовий податок не потребує рішення та не скидає використані спроби', () => {
  for (const amount of [0, 1, 2]) {
    const { s, p } = taxStop(3, amount);
    assert.equal(s.pending, undefined);
    assert.equal(s.cellResult?.taxResult?.roll, null);
    assert.equal(projectTurn('active', s, 'a')?.allowed[0]?.label, 'Завершити без списання');
    confirm(s);
    assert.deepEqual([p.taxAttemptsUsed, p.balanceCents, p.debtCents], [3, amount, 0]);
  }
});

test('F24 / S04. Усі 100 результатів кожної спроби, одна оплата, збереження лічильника й бонусу', () => {
  for (const [used, chance, multiplier] of [
    [0, 50, 2],
    [1, 25, 5],
    [2, 10, 10],
  ] as const) {
    for (let n = 1; n <= 100; n++) {
      const { s, p } = taxStop(used);
      const liability = 540000 * multiplier;
      const debt = Math.max(0, liability - 2_000_000);
      const remaining = Math.max(0, 2_000_000 - liability);
      assert.deepEqual(s.pending!.tax!.risk, {
        attempt: used + 1,
        chance,
        multiplier,
        liabilityCents: liability,
        shortageCents: debt,
        remainingCents: remaining,
      });
      const id = s.pending!.id;
      let calls = 0;
      playTurn('active', s, 'a', { type: 'choose-option', stepId: id, optionId: 'evade' }, () => {
        calls++;
        return n;
      });
      const won = n <= chance;
      const record = s.cellResult!.taxResult!;
      assert.deepEqual(
        [
          calls,
          record.stopId,
          record.roll,
          record.liabilityCents,
          record.paidCents,
          record.addedDebtCents,
        ],
        [1, id, n, won ? 0 : liability, won ? 0 : Math.min(liability, 2_000_000), won ? 0 : debt],
      );
      assert.deepEqual(
        [p.balanceCents, p.debtCents, p.taxAttemptsUsed, s.players['b']!.taxAttemptsUsed],
        [won ? 2_000_000 : remaining, won ? 0 : debt, used + 1, 0],
      );
      assert.throws(() => choose(s, 'evade'), InvalidAction);
      assert.throws(() => choose(s, 'pay'), InvalidAction);
      confirm(s);
      assert.ok(s.bonusTurn);
      if (!won && debt) {
        assert.deepEqual([p.circle, p.cell], ['inner', 1]);
        assert.equal(roll(s, 1).dice.length, 1);
        credit(p, debt);
        assert.deepEqual([p.circle, p.cell, p.taxAttemptsUsed], ['outer', 1, used + 1]);
      } else assert.deepEqual([p.circle, p.cell], ['outer', 6]);
    }
  }
});

test('F07 / F24. Тайм-аут після 3/3 залишає сплату без бонусу за дубль', () => {
  const { s, p } = taxStop(3);
  expireTurn(s, () => assert.fail('Доступна лише сплата'));
  assert.deepEqual([s.currentId, p.balanceCents, p.taxAttemptsUsed], ['b', 1460000, 0]);
});

test('F14. Чорний піар на обох колах без списання, прохід повз піар, податкову та відпочинок', () => {
  for (const [circle, cell] of [
    ['inner', 10],
    ['outer', 10],
    ['outer', 30],
  ] as const) {
    const s = session(),
      p = s.players['a']!;
    Object.assign(p, { circle, cell: cell - 3, image: -1 });
    roll(s, ...(circle === 'inner' ? [3] : [1, 2]));
    confirm(s);
    assert.deepEqual([p.image, p.balanceCents, p.debtCents], [-2, 2000000, 0]);
  }
  for (const [circle, cell] of [
    ['inner', 8],
    ['inner', 17],
    ['inner', 10],
    ['outer', 20],
    ['outer', 10],
    ['outer', 30],
    ['outer', 6],
    ['outer', 33],
  ] as const) {
    const s = session(),
      p = s.players['a']!;
    Object.assign(p, { circle, cell: cell - 2, taxAttemptsUsed: 2 });
    roll(s, ...(circle === 'inner' ? [3] : [1, 2]));
    assert.equal(s.pending?.tax, undefined);
    // F14 / F17. Через №33 проходимо без податку, але на №34 діє картка.
    const change = cell === 33 ? s.cellResult!.card!.amountCents : 0;
    assert.deepEqual(
      [p.image, p.skipTurn, p.taxAttemptsUsed, p.balanceCents],
      [0, false, 2, 2000000 + change],
    );
  }
});

test('F11 / F14. 1D6 та всі пари 2D6 у кожній позиції обох кіл', () => {
  for (const circle of ['inner', 'outer'] as const) {
    const length = circle === 'inner' ? 18 : 40;
    for (let start = 1; start <= length; start++)
      for (let d = 1; d <= 6; d++)
        for (let e = 1; e <= (circle === 'inner' ? 1 : 6); e++) {
          const s = session();
          const player = s.players['a']!;
          player.circle = circle;
          player.cell = start;
          const dice = circle === 'inner' ? [d] : [d, e];
          const move = roll(s, ...dice);
          assert.deepEqual(move.dice, dice);
          const steps = circle === 'inner' ? d : d + e;
          assert.equal(move.path.length, steps);
          assert.ok(!move.path.includes(start));
          assert.equal(player.cell, ((start + steps - 1) % length) + 1);
          assert.ok(move.cellType);
          assert.equal(s.extraTurn, circle === 'outer' && d === e);
          assert.equal(player.skipTurn, move.cellType === 'rest' && !s.extraTurn);
          assert.equal(player.image, move.cellType === 'pr' ? -1 : 0);
        }
  }
});

test('F11. Перехід через №40, власний тендер на шляху й на фініші, підтвердження без повтору', () => {
  const s = session();
  const player = s.players['a']!;
  Object.assign(player, { circle: 'outer', cell: 39, tenders: ['UA', 'США'] });
  assert.deepEqual(roll(s, 2, 3).path, [40, 1, 2, 3, 4]);
  assert.equal(player.stock, 200);
  confirm(s);
  assert.equal(player.stock, 200);
  roll(s, 1);
  confirm(s);
  assert.equal(roll(s, 3, 2).cellType, 'tender');
  assert.equal(player.stock, 750);
  confirm(s);
  assert.equal(player.stock, 750);
});

test('F11 / F31. Відпочинок знімається один раз без продажу та кидка, навіть у серії пропусків', () => {
  for (const cell of [8, 17, 20]) {
    const s = session();
    const a = s.players['a']!,
      b = s.players['b']!;
    a.shares['Байт'] = 1;
    a.cell = cell - 3;
    if (cell === 20) a.circle = 'outer';
    roll(s, ...(cell === 20 ? [1, 2] : [3]));
    confirm(s);
    assert.equal(a.skipTurn, true);
    b.cell = 7;
    roll(s, 1);
    confirm(s);
    assert.deepEqual(s.skipped, ['a', 'b']);
    assert.equal(s.round, 3);
    assert.equal(s.currentId, 'a');
    assert.equal(a.skipTurn, false);
    assert.equal(b.skipTurn, false);
    assert.equal(a.cell, cell);
    assert.equal(a.shares['Байт'], 1);
    roll(s, ...(cell === 20 ? [2, 3] : [2]));
    assert.equal(a.cell, cell === 20 ? 25 : cell === 17 ? 1 : 10);
  }
});

test('S02. Фарт, серія дублів останнього учасника та нове коло після боргу', () => {
  const s = session();
  s.currentId = 'b';
  const b = s.players['b']!;
  b.circle = 'outer';
  b.cell = 14;
  const id = s.rollId!;
  assert.equal(roll(s, 3, 3).lucky, true);
  assert.equal(b.skipTurn, false);
  confirm(s);
  assert.equal(s.luckyBonus, true);
  assert.equal(s.currentId, 'b');
  assert.equal(s.round, 1);
  assert.throws(() => playTurn('active', s, 'b', { type: 'roll', stepId: id }), InvalidAction);
  for (let i = 0; i < 5; i++) {
    roll(s, 2, 2);
    confirm(s);
    assert.equal(s.currentId, 'b');
    assert.equal(s.round, 1);
  }
  roll(s, 1, 1);
  b.circle = 'inner';
  b.cell = 1;
  confirm(s);
  assert.equal(s.bonusTurn, true);
  assert.equal(roll(s, 3).from, 1);
  confirm(s);
  assert.equal(s.currentId, 'a');
  assert.equal(s.round, 2);
});

test('F07. Після 120 с Фарт не дає бонус і не спричиняє пропуск', () => {
  const s = session();
  Object.assign(s.players['a']!, { circle: 'outer', cell: 14 });
  roll(s, 3, 3);
  expireTurn(s);
  assert.equal(s.currentId, 'b');
  assert.equal(s.extraTurn, false);
  assert.equal(s.players['a']!.skipTurn, false);
  roll(s, 1);
  confirm(s);
  assert.equal(s.currentId, 'a');
  assert.equal(s.bonusTurn, false);
});

test('F30. Шість різних пакетів по 51% відкривають жеребкування лише після останнього бонусу', () => {
  for (const size of [1019, 1020]) {
    const order = ['a', 'b', 'c', 'd', 'e', 'f'];
    const s = session(order);
    companies.forEach((name, i) => {
      s.players[order[i]!]!.shares[name] = i ? 1020 : size;
    });
    s.currentId = 'f';
    s.players['f']!.circle = 'outer';
    roll(s, 2, 2);
    confirm(s);
    assert.equal(s.round, 1);
    assert.equal(s.phase, 'before-roll');
    roll(s, 1, 2);
    // F25 / F30. На №08 спершу закриваємо спробу за посаду.
    assert.equal(s.pending?.director?.kind, 'select');
    choose(s, companies[5]);
    confirm(s);
    assert.equal(s.phase, size < 1020 ? 'before-roll' : 'd20');
    assert.equal(s.round, size < 1020 ? 2 : 1);
    assert.deepEqual(s['roundSeries'], size < 1020 ? undefined : { round: 1, order });
  }
});
