import { randomInt } from 'node:crypto';
import type { TaxAssessment } from '../src/contracts/game-sync.ts';
import { debit, money, portionCents, type Player } from './accounting.mts';

const attempts = [
  { chance: 50, multiplier: 2 },
  { chance: 25, multiplier: 5 },
  { chance: 10, multiplier: 10 },
] as const;

export function assessTax(player: Player): TaxAssessment {
  // E05. У старих партіях до DEV-23 лічильник ще не використовувався.
  const attemptsUsed = (player.taxAttemptsUsed ??= 0);
  const { balanceCents } = player;
  // E07.8 / F24. Усі три ставки мають спільну базу, округлення перед додаванням.
  const vatCents = portionCents(balanceCents, 20, 100);
  const militaryCents = portionCents(balanceCents, 5, 100);
  const socialCents = portionCents(balanceCents, 2, 100);
  const totalCents = vatCents + militaryCents + socialCents;
  const tax: TaxAssessment = {
    balanceCents,
    attemptsUsed,
    vatCents,
    militaryCents,
    socialCents,
    totalCents,
    afterPaymentCents: balanceCents - totalCents,
  };
  const attempt = attempts[attemptsUsed];
  if (totalCents && attempt) {
    const liabilityCents = totalCents * attempt.multiplier;
    tax.risk = {
      ...attempt,
      attempt: attemptsUsed + 1,
      liabilityCents,
      remainingCents: Math.max(0, balanceCents - liabilityCents),
      shortageCents: Math.max(0, liabilityCents - balanceCents),
    };
  }
  return tax;
}

export function taxOffer(tax: TaxAssessment) {
  const option = (id: string, label: string) => ({
    id,
    label,
    enabled: true,
    effects: {},
    result: '',
  });
  const options = [option('pay', 'Сплатити податки')];
  if (tax.risk) options.push(option('evade', 'Ухилитися від сплати податків'));
  return { title: 'Податкова', mandatory: true, tax, options };
}

// E05 / F24. Для рішення беремо збережені суми. Число розіграшу виникає лише після вибору.
export function settleTax(
  player: Player,
  tax: TaxAssessment,
  stopId: string,
  choice: string,
  draw = () => randomInt(1, 101),
) {
  if (player.balanceCents !== tax.balanceCents || player.taxAttemptsUsed !== tax.attemptsUsed)
    return null;
  let roll: number | null = null;
  let liabilityCents = tax.totalCents;
  let message: string;
  if (!tax.totalCents && choice === 'zero') {
    message = 'До сплати 0. Баланс і борг не змінилися.';
  } else if (tax.totalCents && choice === 'pay') {
    message = 'Податки сплачено. ' + debit(player, liabilityCents);
    player.taxAttemptsUsed = 0;
  } else if (tax.risk && choice === 'evade') {
    const { chance, liabilityCents: penalty, attempt } = tax.risk;
    roll = draw();
    const success = roll <= chance;
    liabilityCents = success ? 0 : penalty;
    message = 'Випало ' + roll + ' зі 100. Для успіху потрібно до ' + chance + ' включно. ';
    message += success
      ? 'Успіх. До сплати 0. Баланс і борг не змінилися.'
      : 'Невдача. До сплати ' + money(liabilityCents) + '. ' + debit(player, liabilityCents);
    player.taxAttemptsUsed = attempt;
  } else return null;
  return {
    message: message + ' Використано спроб ' + player.taxAttemptsUsed + '/3.',
    choice,
    taxResult: {
      stopId,
      assessment: tax,
      roll,
      liabilityCents,
      paidCents: tax.balanceCents - player.balanceCents,
      addedDebtCents: Math.max(0, liabilityCents - tax.balanceCents),
      balanceCents: player.balanceCents,
      debtCents: player.debtCents,
      circle: player.circle,
      cell: player.cell,
      taxAttemptsUsed: player.taxAttemptsUsed,
    },
  };
}
