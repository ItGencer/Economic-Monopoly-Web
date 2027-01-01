import assert from 'node:assert/strict';
import { test } from 'node:test';
import { session } from './test-session.mts';
import { expireTurn, type Session } from './session.mts';
import { finishDirector, playTurn, InvalidAction, projectTurn } from './turn.mts';
import { finalChance } from './director.mts';
import { sellShares } from './market.mts';

function stop(indices: number[], image = 5, cell = 8) {
  const s = session();
  const p = s.players['a']!;
  Object.assign(p, { circle: 'outer', cell: cell - 2, image, hasReachedOuter: true });
  Object.keys(s.bank)
    .sort()
    .forEach((name, i) => {
      const index = indices[i];
      if (index === undefined) return;
      const held = index === -1 ? 1019 : 1020;
      p.shares[name] = held;
      const office = s.bank[name]!;
      office.freeShares = 2000 - held;
      if (index > 0) {
        office.index = index;
        office.directorId = 'a';
        p.positions.push(name);
      }
    });
  playTurn('active', s, 'a', { type: 'roll', stepId: s.rollId! }, () => 1);
  return s;
}
function choose(s: Session, optionId: string, ...dice: number[]) {
  const intent = { type: 'choose-option', optionId, stepId: s.pending!.id } as const;
  playTurn('active', s, 'a', intent, () => {
    const n = dice.shift();
    assert.ok(n);
    return n;
  });
  assert.equal(dice.length, 0);
  assert.throws(() => playTurn('active', s, 'a', intent), InvalidAction);
}
test('F25. Усі чотири позиції, 1 019, одна картка, пріоритет вільних посад і відмова', () => {
  for (const cell of [8, 18, 28, 38]) {
    const s = stop([-1, 4], 5, cell);
    assert.equal(s.phase, 'result');
    assert.equal(s.pending, undefined);
  }
  const s = stop([5, 5, 0, 0]);
  const names = Object.keys(s.bank).sort().slice(2, 4);
  assert.deepEqual(s.pending!.director, { kind: 'select', companies: names });
  assert.equal(projectTurn('active', s, 'b')!.director, undefined);
  assert.throws(() => choose(s, 'final'), InvalidAction);
  choose(s, names[1]!);
  assert.deepEqual(s.pending!.director, { kind: 'confirm', company: names[1], image: 5 });
  const before = structuredClone(s.bank);
  choose(s, 'decline');
  assert.deepEqual(s.bank, before);
  assert.equal(s.players['a']!.image, 5);
  assert.equal(s.phase, 'result');
  assert.equal(s.cellResult?.contest, undefined);
});
test('F25 / S05. Індекс залишається після відновлення, строга перемога, втрата при продажу', () => {
  for (const index of [2, 3, 4, 5]) {
    let s = stop([0], 10);
    const name = Object.keys(s.bank).sort()[0]!;
    choose(s, name);
    choose(s, 'attempt', index);
    const step = s.pending!.director!;
    assert.equal(step.kind, 'roll');
    assert.equal(step.index, index);
    assert.equal(s.bank[name]!.index, null);
    choose(s, 'director-die', 2);
    s = JSON.parse(JSON.stringify(s));
    assert.equal(s.phase, 'director-roll');
    finishDirector(s, () => 6);
    assert.equal(s.cellResult!.contest!.attemptId, step.attemptId);
    assert.deepEqual(s.bank[name], { freeShares: 980, directorId: 'a', index });
    assert.deepEqual(s.players['a']!.positions, [name]);
    assert.throws(() => finishDirector(s), InvalidAction);
    assert.ok(sellShares(s, name, 1));
    assert.deepEqual(s.bank[name], { freeShares: 981, directorId: null, index: null });
    assert.deepEqual(s.players['a']!.positions, []);
  }
});
test('F25. Нічия або поразка з від’ємним іміджем дає рівно один штраф', () => {
  for (const image of [5, -10]) {
    const s = stop([0], image);
    const name = Object.keys(s.bank).sort()[0]!;
    choose(s, name);
    choose(s, 'attempt', 4);
    choose(s, 'director-die', 2);
    finishDirector(s, () => 3);
    const r = s.cellResult!.contest!;
    assert.deepEqual([r.playerTotal, r.bankTotal, r.won], [2 + image, 7, false]);
    assert.equal(s.players['a']!.image, image - 10);
    assert.deepEqual(s.bank[name], { freeShares: 980, directorId: null, index: null });
    expireTurn(s);
    assert.equal(s.players['a']!.image, image - 10);
    assert.equal(s.currentId, 'b');
  }
});
test('E07.2. Точні приклади шансів, 2–6 незалежних кубиків', () => {
  for (const [indices, winning] of [
    [[2, 3], 0],
    [[5, 5], 3],
    [[4, 5], 1],
    [[2, 4, 5], 35],
    [[4, 5, 5, 5], 1074],
    [[5, 5, 5, 5, 5], 7524],
    [[2, 3, 4, 5, 5, 5], 45437],
  ] as const) {
    const chance = finalChance(indices.map((index, i) => ({ company: String(i), index })));
    assert.equal(chance.combinations, 6 ** indices.length);
    assert.equal(chance.winning, winning);
    assert.equal(chance.maximum, 6 * indices.reduce<number>((sum, n) => sum + n, 0));
  }
});
test('F26. За 0% можна відмовитися або підтвердити. Не можна вибрати частину карток', () => {
  const s = stop([2, 3], 20);
  const before = structuredClone(s.bank);
  choose(s, 'decline');
  assert.deepEqual(s.bank, before);
  const lost = stop([2, 3], 20);
  const p = lost.players['a']!;
  const shares = structuredClone(p.shares);
  choose(lost, 'final', 6, 6);
  assert.equal(lost.cellResult!.finalScore!.total, 30);
  assert.deepEqual(p.shares, shares);
  assert.deepEqual(p.positions, []);
  assert.equal(p.image, 20);
  assert.ok(Object.values(lost.bank).every((c) => c.index === null && c.directorId === null));
});
test('S05. Межа 50/51 і приклад 85. Після перемоги немає бонусу або нового раунду', () => {
  for (const [indices, dice, total] of [
    [[2, 4, 5], [5, 5, 4], 50],
    [[2, 4, 5], [5, 4, 5], 51],
    [[4, 5, 5, 5], [5, 4, 3, 6], 85],
  ] as const) {
    const s = stop([...indices], -10);
    const before = structuredClone(s.players['a']!.shares);
    choose(s, 'final', ...dice);
    const score = s.cellResult!.finalScore!;
    assert.equal(score.total, total);
    assert.equal(score.won, total >= 51);
    assert.equal(s.players['a']!.positions.length, total < 51 ? 0 : indices.length);
    assert.deepEqual(s.players['a']!.shares, before);
    assert.equal(s.winnerId, total >= 51 ? 'a' : undefined);
    playTurn('active', s, 'a', { type: 'confirm-result', stepId: s.cellResult!.id });
    assert.equal(s.bonusTurn, total < 51);
    assert.equal(s.round, 1);
  }
});
