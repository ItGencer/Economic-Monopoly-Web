import type { Session } from './session.mts';

export type Player = Session['players'][string];
const format = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 });
export const money = (cents: number) => format.format(cents / 100);

function cents(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Некоректна сума в сотих');
  return value;
}

// E07.8. Округлюємо кожну складову окремо. Цілий добуток зберігає точну половину сотої.
export function portionCents(amountCents: number, numerator: number, denominator: number) {
  const product = BigInt(cents(amountCents)) * BigInt(cents(numerator));
  const divisor = BigInt(cents(denominator));
  return cents(Number((product + divisor / 2n) / divisor));
}

export function canExit(player: Player) {
  return (
    player.circle === 'inner' &&
    !player.hasReachedOuter &&
    player.successfulDeals === 5 &&
    player.balanceCents > 0 &&
    player.debtCents === 0
  );
}

export function leave(player: Player) {
  player.hasReachedOuter = true;
  player.circle = 'outer';
  player.cell = 1;
}

// F19 / S04. Розрахунок змінює лише одержувача. Виплата під час чужого ходу не змінює чергу.
export function credit(player: Player, amountCents: number) {
  const repaid = Math.min(player.debtCents, cents(amountCents));
  const added = amountCents - repaid;
  player.balanceCents = cents(player.balanceCents + added);
  player.debtCents -= repaid;
  let message =
    'Виплата ' +
    money(amountCents) +
    '. Погашено ' +
    money(repaid) +
    ', залишок боргу ' +
    money(player.debtCents) +
    ', на баланс додано ' +
    money(added) +
    '.';
  if (player.circle === 'inner' && player.hasReachedOuter && !player.debtCents) {
    leave(player);
    message += ' Борг погашено. Ви автоматично повернулися на «Імідж» №01 без картки.';
  }
  return message;
}

export function debit(
  player: Player,
  amountCents: number,
  source: 'mandatory' | 'chance' = 'mandatory',
) {
  // F17. Тільки негативна картка за наявного боргу залишає кошти недоторканими.
  const available = source === 'chance' && player.debtCents > 0 ? 0 : player.balanceCents;
  const paid = Math.min(available, cents(amountCents));
  const shortage = amountCents - paid;
  player.debtCents = cents(player.debtCents + shortage);
  player.balanceCents -= paid;
  let message =
    'Списано ' +
    money(paid) +
    ', до боргу додано ' +
    money(shortage) +
    '. Баланс ' +
    money(player.balanceCents) +
    '. Борг ' +
    money(player.debtCents) +
    '.';
  if (shortage && player.circle === 'outer') {
    player.circle = 'inner';
    player.cell = 1;
    player.hasReachedOuter = true;
    message += ' Через нестачу коштів ви перейшли на Start №01 внутрішнього кола.';
  }
  return message;
}

export function bankPayment(player: Player) {
  const amount = player.image * 100_000;
  if (amount === 0) return 'Імідж 0. Баланс і борг не змінилися.';
  return (
    'Імідж ' +
    player.image +
    ' × 1 000 = ' +
    money(amount) +
    '. ' +
    (amount > 0 ? credit(player, amount) : debit(player, -amount))
  );
}
