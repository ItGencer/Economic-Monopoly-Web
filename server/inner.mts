import { randomInt } from 'node:crypto';
import type { ChanceCard, TurnView } from '../src/contracts/game-sync.ts';
import { canExit, credit, debit, leave, money, type Player } from './accounting.mts';

type Receipt = {
  card?: ChanceCard;
  message: string;
  choice: string;
  die?: number;
  stake?: number;
  deal?: NonNullable<TurnView['deal']>;
  exit?: 'leave' | 'stay';
};
export type InnerStep =
  | { kind: 'deal'; deal: NonNullable<TurnView['deal']> }
  | { kind: 'casino' }
  | { kind: 'bet'; stake: number }
  | { kind: 'exit'; receipt: Receipt };

const option = (id: string, label: string) => ({
  id,
  label,
  enabled: true,
  effects: {},
  result: '',
});
const decline = option('decline', 'Відмовитися');

export function innerOffer(inner: InnerStep) {
  const base = { inner, mandatory: true };
  switch (inner.kind) {
    case 'deal':
      return { ...base, title: 'Угода', options: [option('accept', 'Прийняти угоду'), decline] };
    case 'casino':
      return {
        ...base,
        title:
          'Зіграєте в казино? За вгадану парність отримаєте подвійну ставку, за помилку втратите одну.',
        options: [option('accept', 'Погодитися'), decline],
      };
    case 'bet':
      return {
        ...base,
        title:
          'Виберіть ставку й парність. Кошти залишаються на рахунку до кидка. Нестача при програші стане боргом.',
        options: [option('even', 'Парне'), option('odd', 'Непарне')],
      };
    case 'exit':
      return {
        ...base,
        title: 'Перший вихід на зовнішнє коло',
        options: [option('leave', 'Перейти на зовнішнє коло'), option('stay', 'Залишитися')],
      };
  }
}

// F15. Сума й індекс мають окремі незалежні розіграші до показу пропозиції.
export function dealStep(image: number, draw = (limit: number) => randomInt(limit)): InnerStep {
  const amountCents = (500 + 100 * draw(16)) * 100;
  const index = 2 + draw(9);
  const minimum = index - image;
  const winningFaces = Math.max(0, Math.min(6, 7 - minimum));
  return { kind: 'deal', deal: { amountCents, index, minimum, winningFaces } };
}

// F20. Перевіряємо перший вихід після зарахування надлишку та оновлення лічильника.
export function afterPayment(player: Player, receipt: Receipt): Receipt | InnerStep {
  if (player.circle !== 'inner' || player.hasReachedOuter) return receipt;
  if (canExit(player)) {
    return { kind: 'exit', receipt };
  } else if (player.successfulDeals === 5) {
    receipt.message +=
      ' Збережено 5/5. Для виходу потрібно ' +
      (player.debtCents > 0 ? 'погасити борг і мати додатний баланс.' : 'мати додатний баланс.');
  }
  return receipt;
}

export function decideInner(
  player: Player,
  step: InnerStep,
  choice: string,
  roll = () => randomInt(1, 7),
): Receipt | InnerStep {
  if (step.kind === 'exit') {
    const receipt = step.receipt;
    if (choice === 'stay') {
      player.successfulDeals = 0;
      return {
        ...receipt,
        exit: 'stay',
        message: receipt.message + ' Ви залишилися на внутрішньому колі. Успішні угоди 0/5.',
      };
    }
    leave(player);
    return {
      ...receipt,
      exit: 'leave',
      message: receipt.message + ' Ви перейшли на «Імідж» №01 без картки. Наступний рух на 2D6.',
    };
  }
  if (choice === 'decline')
    return {
      choice,
      message:
        step.kind === 'deal'
          ? 'Ви відмовилися від угоди. Показники збережено.'
          : 'Ви відмовилися від гри в казино. Показники збережено.',
    };
  if (step.kind === 'casino') return { kind: 'bet', stake: 100 };
  const die = roll();
  if (step.kind === 'deal') {
    const { deal } = step;
    const total = die + player.image;
    const calculation =
      'Кидок ' +
      die +
      ', імідж ' +
      player.image +
      ', разом ' +
      total +
      '. Індекс ' +
      deal.index +
      '. ';
    if (total < deal.index) {
      player.image--;
      return {
        choice,
        die,
        deal,
        message: calculation + 'Угода зірвалася. Імідж зменшився на 1 до ' + player.image + '.',
      };
    }
    if (!player.hasReachedOuter) player.successfulDeals = Math.min(5, player.successfulDeals + 1);
    return afterPayment(player, {
      choice,
      die,
      deal,
      message: calculation + 'Угода успішна. ' + credit(player, deal.amountCents),
    });
  }
  const stake = step.stake;
  const message =
    'Ставка ' +
    money(stake * 100) +
    ' на ' +
    (choice === 'even' ? 'парне' : 'непарне') +
    '. Випало ' +
    die +
    '. ';
  if ((die % 2 === 0) === (choice === 'even')) {
    return afterPayment(player, {
      choice,
      die,
      stake,
      message: message + 'Ви виграли. ' + credit(player, stake * 200),
    });
  }
  return afterPayment(player, {
    choice,
    die,
    stake,
    message: message + 'Ви програли. ' + debit(player, stake * 100),
  });
}
