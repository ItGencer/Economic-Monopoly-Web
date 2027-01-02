import { createHash } from 'node:crypto';
import type { EntryRequest } from '../src/contracts/game-entry.ts';
import type { AuctionIntent, AuctionView, TurnIntent } from '../src/contracts/game-sync.ts';
import type { Player } from './accounting.mts';
import { minimumBid } from './auction.mts';
import { quantityFor } from './auction-settlement.mts';
import { buybackCents, prices } from './market.mts';
import type { TurnState } from './turn.mts';

export type Difficulty = Extract<EntryRequest, { mode: 'create' }>['level'];

// E07.10 / M01. Це вподобання, а не обмеження гри. Резерв у сотих,
// частки визначають готовність витрачати кошти й ризикувати.
const strategies = {
  low: { reserve: 500_000, risk: 0.2, invest: 0.35, stake: 0.02, premium: 0.05 },
  medium: { reserve: 250_000, risk: 0.6, invest: 0.7, stake: 0.05, premium: 0.25 },
  high: { reserve: 50_000, risk: 0.95, invest: 1, stake: 0.1, premium: 0.6 },
};

// E05. Однаковий знімок дає той самий вибір навіть після перезапуску.
// Для кидків, індексів і карток цей вибір не використовується.
function preference(stepId: string, actor: string) {
  return (
    createHash('sha256')
      .update(stepId + ':' + actor)
      .digest()
      .readUInt32BE() /
    2 ** 32
  );
}

// F12. Спочатку продаємо надлишок понад контроль. Без боргу бережемо
// контрольний пакет. Після одного продажу переходимо до кидка.
function sale(player: Player, reserve: number, stepId: string): TurnIntent | undefined {
  const need = player.debtCents || (player.circle === 'outer' ? reserve - player.balanceCents : 0);
  if (need <= 0 || player.skipTurn) return;
  const lots = Array.from(prices, ([company, price]) => {
    const held = player.shares[company] ?? 0;
    const spare = held >= 1020 ? held - 1020 : held;
    return { company, held, spare, cents: buybackCents(price) };
  });
  const lot = lots.sort((a, b) => b.spare * b.cents - a.spare * a.cents)[0]!;
  const target = lot.spare ? lot : player.debtCents ? lots.find((l) => l.held) : undefined;
  if (!target) return;
  const quantity = Math.min(target.spare || target.held, Math.ceil(need / target.cents));
  return { type: 'sell-shares', stepId, company: target.company, quantity };
}

export function botTurn(
  turn: Pick<TurnState, 'phase' | 'pending' | 'rollId' | 'sale' | 'cellResult'>,
  actor: string,
  p: Player,
  level: Difficulty,
): TurnIntent {
  const { reserve, risk, invest, stake } = strategies[level];
  if (turn.phase === 'before-roll') {
    const stepId = turn.rollId ?? 'initial';
    return (!turn.sale && sale(p, reserve, stepId)) || { type: 'roll', stepId };
  }
  if (turn.phase === 'result') return { type: 'confirm-result', stepId: turn.cellResult!.id };
  const { id: stepId, inner, director, tax, market, options } = turn.pending!;
  const sample = preference(stepId, actor);
  const choose = (optionId: string, quantity?: number): TurnIntent => ({
    type: 'choose-option',
    stepId,
    optionId,
    ...(quantity !== undefined && { quantity }),
  });
  const decline = choose('decline');
  const budget = Math.max(0, p.balanceCents - reserve);
  if (inner) {
    switch (inner.kind) {
      case 'deal': {
        const chance = inner.deal.winningFaces / 6;
        return sample < chance * (0.7 + risk) ? choose('accept') : decline;
      }
      case 'casino':
        return sample < risk * (p.balanceCents >= 10_000 ? 1 : 0.25) ? choose('accept') : decline;
      case 'bet': {
        // F16. Розмір не залежить від ID кроку, що зміниться після set-stake.
        const amount =
          100 * Math.max(1, Math.min(20, Math.floor((p.balanceCents * stake) / 10_000)));
        if (inner.stake !== amount) return { type: 'set-stake', stepId, stake: amount };
        return choose(sample < 0.5 ? 'even' : 'odd');
      }
      case 'exit':
        return choose(budget > 0 || sample < risk ? 'leave' : 'stay');
    }
  }
  if (market) {
    if (market.kind === 'client') {
      const urgent = p.balanceCents <= reserve;
      const favorable = market.image >= market.index;
      if (!urgent && !favorable && sample > risk) return decline;
      return choose(
        'sell-stock',
        urgent || favorable ? market.limit : Math.ceil(market.limit * invest),
      );
    }
    if (market.kind === 'tender') {
      // F22. При великому непроданому запасі менше потреби у новому тендері.
      const stocked = p.stock * 100 > p.balanceCents;
      const interest = stocked ? invest * risk : invest;
      return market.price * 100 <= budget && sample < interest ? choose('buy-tender') : decline;
    }
    const need = 1020 - market.held;
    const limit = Math.min(market.limit, Math.floor(budget / (market.price * 100)));
    if (need > 0 && limit >= need) return choose('buy-shares', need);
    if (!limit || sample >= invest || need <= 0) return decline;
    return choose('buy-shares', Math.ceil(limit * invest));
  }
  if (tax) {
    const attempt = tax.risk;
    return choose(attempt && sample < (risk * attempt.chance) / 50 ? 'evade' : 'pay');
  }
  if (director) {
    switch (director.kind) {
      case 'select':
        return choose(director.companies[Math.floor(sample * director.companies.length)]!);
      case 'confirm':
        return director.image >= 6 || (director.image >= -2 && sample < risk)
          ? choose('attempt')
          : decline;
      case 'roll':
        return choose('director-die');
      case 'final': {
        // F26. Більший шанс підвищує готовність спробувати, єдиного порога немає.
        const chance = director.winning / director.combinations;
        return sample < chance ** (2 - 1.6 * risk) ? choose('final') : decline;
      }
    }
  }
  // F18. Реклама й імідж використовують лише вже згенеровані доступні картки.
  const purchases = options.flatMap((o) =>
    o.enabled && o.purchase && o.purchase.priceCents <= budget
      ? [{ id: o.id, gain: o.purchase.gain }]
      : [],
  );
  const best = purchases.sort((a, b) => b.gain - a.gain)[0];
  if (best && (p.image < 0 || sample < invest)) return choose(best.id);
  return decline;
}

// F27–F30. Тут доступні лише власний баланс і персональна проєкція торгів.
export function botAuction(
  lot: AuctionView,
  actor: string,
  balance: number,
  level: Difficulty,
): AuctionIntent {
  const base = { type: 'auction', stepId: lot.stepId } as const;
  const { reserve, premium } = strategies[level];
  if (lot.stage === 'draw') return { ...base, decision: 'draw' };
  if (lot.stage === 'list') {
    const surplus = lot.holdings[actor]! - 1020;
    const needed = Math.ceil((reserve - balance) / (lot.price * 100));
    return { ...base, decision: 'list', quantity: Math.max(20, Math.min(surplus, needed)) };
  }
  const minimum = minimumBid(lot, actor);
  const value = quantityFor(lot, actor) * lot.price * 100;
  const ceiling = Math.min(balance, Math.round(value * (1 + premium)));
  if (minimum > ceiling) return { ...base, decision: 'pass' };
  // Крок не менший за ціну однієї акції. Навіть великий лот
  // не потребує тисяч послідовних підвищень між двома ботами.
  const amountCents = Math.min(ceiling, minimum + Math.floor((value * premium) / 4));
  return { ...base, decision: 'bid', amountCents };
}
