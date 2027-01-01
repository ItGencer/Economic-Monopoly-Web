import { randomInt, randomUUID } from 'node:crypto';
import type { DirectorCard, DirectorStep, FinalScore } from '../src/contracts/game-sync.ts';
import type { Session } from './session.mts';

const d6 = () => randomInt(1, 7);
export type DirectorRoll = Extract<DirectorStep, { kind: 'roll' }>;
export type DirectorBankRoll = DirectorRoll & { playerDie: number };

// F26. Перебираємо незалежні кидки навіть для однакових індексів.
// Лічильники залишаються цілими до показу відсотка в Angular.
export function finalChance(cards: DirectorCard[]) {
  const combinations = 6 ** cards.length;
  const maximum = 6 * cards.reduce((sum, card) => sum + card.index, 0);
  let winning = 0;
  function count(i: number, total: number) {
    if (i === cards.length) {
      if (total >= 51) winning++;
      return;
    }
    for (let die = 1; die <= 6; die++) count(i + 1, total + die * cards[i]!.index);
  }
  if (maximum >= 51) count(0, 0);
  return { maximum, winning, combinations };
}

export function offices(s: Session) {
  const player = s.players[s.currentId]!;
  const companies: string[] = [],
    cards: DirectorCard[] = [];
  // Порядок JSONB не визначає відповідність картки й кубика після паузи.
  for (const company of Object.keys(s.bank).sort()) {
    const office = s.bank[company]!;
    if ((player.shares[company] ?? 0) < 1020) continue;
    if (office.directorId === null && office.index === null) companies.push(company);
    else if (office.directorId === s.currentId && office.index !== null)
      cards.push({ company, index: office.index });
  }
  return { cards, companies };
}

export function directorStop(s: Session): DirectorStep | null {
  const { cards, companies } = offices(s);
  if (companies.length) return { kind: 'select', companies };
  if (cards.length < 2) return null;
  return { kind: 'final', cards, ...finalChance(cards) };
}

const option = (id: string, label: string) => ({
  id,
  label,
  enabled: true,
  effects: {},
  result: '',
});
export function directorOffer(director: DirectorStep) {
  const base = { director, mandatory: true };
  const decline = option('decline', 'Відмовитися');
  switch (director.kind) {
    case 'select':
      return {
        ...base,
        title: 'Оберіть компанію для однієї спроби',
        options: director.companies.map((name) => option(name, name)),
      };
    case 'confirm':
      return {
        ...base,
        title: 'Спробувати стати директором компанії «' + director.company + '»?',
        options: [option('attempt', 'Спробувати'), decline],
      };
    case 'roll':
      return {
        ...base,
        title: 'Директор компанії «' + director.company + '»',
        options: [option('director-die', 'Кинути D6')],
      };
    case 'final':
      return {
        ...base,
        title: 'Спробувати стати генеральним директором?',
        options: [option('final', 'Спробувати'), decline],
      };
  }
}

export function startAttempt(
  step: Extract<DirectorStep, { kind: 'confirm' }>,
  draw = () => randomInt(2, 6),
): DirectorRoll {
  return { ...step, kind: 'roll', attemptId: randomUUID(), index: draw() };
}

export function contest(s: Session, step: DirectorBankRoll, die = d6) {
  const p = s.players[s.currentId]!;
  const { company, playerDie, image, index } = step;
  const bankDie = die();
  const playerTotal = playerDie + image,
    bankTotal = bankDie + index;
  const won = playerTotal > bankTotal;
  if (won) {
    Object.assign(s.bank[company]!, { directorId: s.currentId, index });
    p.positions.push(company);
  } else p.image -= 10;
  const message =
    '«' +
    company +
    '». Ваш D6 ' +
    playerDie +
    (image < 0 ? ' − ' + -image : ' + ' + image) +
    ' = ' +
    playerTotal +
    '. Банк ' +
    bankDie +
    ' + ' +
    index +
    ' = ' +
    bankTotal +
    '. ' +
    (won
      ? 'Ви здобули посаду директора з індексом ×' + index + '.'
      : (playerTotal === bankTotal ? 'Нічия. ' : 'Поразка. ') +
        'Імідж знизився на 10 до ' +
        p.image +
        '. Картка залишається в банку.');
  return { message, contest: { ...step, bankDie, playerTotal, bankTotal, won } };
}

export function finalRoll(s: Session, cards: DirectorCard[], die = d6): FinalScore {
  const rolls = cards.map((card) => ({ ...card, die: die() }));
  const total = rolls.reduce((sum, r) => sum + r.die * r.index, 0);
  const won = total >= 51;
  if (!won) {
    // S05. Втрачаємо тільки посади. На наступній зупинці право
    // на нову спробу визначатимуть ті самі пакети акцій.
    for (const { company } of cards) {
      Object.assign(s.bank[company]!, { directorId: null, index: null });
    }
    s.players[s.currentId]!.positions = [];
  }
  return { rolls, total, won };
}
