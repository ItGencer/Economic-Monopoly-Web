import { randomInt, randomUUID } from 'node:crypto';
import type {
  AuctionIntent,
  AuctionLot,
  AuctionResult,
  AuctionView,
  ShareDraw,
} from '../src/contracts/game-sync.ts';
import type { Session } from './session.mts';
import { prices, shareDraw } from './market.mts';
import { InvalidAction, nextTurn } from './turn.mts';
import { quantityFor, settle, verifyHoldings } from './auction-settlement.mts';

const bidMs = 120_000;
export type Trade = AuctionView & { openingBids?: Record<string, number> };

function activate(s: Session, lot: AuctionLot, stage: 'draw' | 'list', waiting: string[]) {
  s.phase = stage === 'draw' ? 'd20' : 'auction';
  s.trade = {
    ...lot,
    stage,
    stepId: randomUUID(),
    waiting,
    bids: {},
    passed: [],
    remainingMs: null,
  };
}

export function beginAuction(s: Session, draw?: ShareDraw) {
  if (!s.roundSeries?.completed) s.auctions = [];
  if (draw) s.shareDraw = draw;
  else s.lastSeriesRound = s.roundSeries!.round;
  const order = draw ? draw.holders.map((h) => h.id) : [...s.roundSeries!.order];
  const company = draw?.company ?? '';
  activate(
    s,
    {
      id: randomUUID(),
      eventId: draw?.id ?? randomUUID(),
      company,
      price: prices.get(company) ?? 0,
      order,
      rolls: Object.fromEntries(order.map((id) => [id, []])),
      holdings: Object.fromEntries(draw?.holders.map((h) => [h.id, h.count]) ?? []),
    },
    'draw',
    [...order],
  );
}

// E05. Знімки DEV-24/25 могли зупинитися одразу перед першим кидком.
export function restoreDraw(s: Session) {
  if (s.phase === 'd20' && !s.trade && (s.shareDraw || s.roundSeries)) beginAuction(s, s.shareDraw);
}

// E05 / S03. Навіть пас приховано до останньої відповіді. Спостерігач
// може бачити, хто відповів, але не отримує чужих закритих сум.
export function auctionView(t: Trade, actor: string): AuctionView {
  const { openingBids, ...view } = t;
  if (t.stage === 'closed') {
    view.bids = t.bids[actor] === undefined ? {} : { [actor]: t.bids[actor]! };
  }
  return view;
}

function listLot(s: Session, number: 1 | 2) {
  const series = s.roundSeries!;
  const { order } = series;
  const seller = order[number - 1]!;
  const company = series.companies![seller];
  if (!company) throw new InvalidAction();
  activate(
    s,
    {
      eventId: series.eventId!,
      id: randomUUID(),
      number,
      order,
      rolls: series.rolls!,
      seller,
      company,
      price: prices.get(company)!,
      holdings: Object.fromEntries(order.map((id) => [id, s.players[id]!.shares[company] ?? 0])),
    },
    'list',
    [seller],
  );
}

function openBidding(s: Session, t: Trade) {
  s.phase = 'auction';
  t.stage = 'closed';
  t.waiting = t.order.filter((id) => id !== t.seller);
  t.stepId = randomUUID();
  t.remainingMs = bidMs;
}

// F27. Порівнюємо послідовності лексикографічно. Перекидання змінює
// порядок лише всередині групи з однаковими попередніми результатами.
function drawDie(s: Session, t: Trade, actor: string, die: number) {
  t.rolls[actor]!.push(die);
  t.waiting = t.waiting.filter((id) => id !== actor);
  if (t.waiting.length) return;
  const compare = (a: string, b: string) => {
    const x = t.rolls[a]!,
      y = t.rolls[b]!;
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i]! - x[i]!;
    return 0;
  };
  t.order.sort(compare);
  t.waiting = t.order.filter((id) =>
    t.order.some((other) => id !== other && compare(id, other) === 0),
  );
  if (t.waiting.length) {
    t.stepId = randomUUID();
    return;
  }
  if (t.company) return openBidding(s, t);
  // F30. Другий продавець може придбати контроль у першому лоті.
  // Фіксуємо його початкову компанію разом із результатом D20.
  const companies = Object.fromEntries(
    t.order.map((id) => [
      id,
      Object.keys(s.bank).find((name) => (s.players[id]!.shares[name] ?? 0) >= 1020),
    ]),
  );
  Object.assign(s.roundSeries!, { order: t.order, rolls: t.rolls, eventId: t.eventId, companies });
  listLot(s, 1);
}

export function finishSeries(s: Session) {
  const first = s.opening.order[0]!;
  s.round = (s.round ?? 1) + 1;
  nextTurn(s, first, false, true);
}

function closeLot(s: Session, t: Trade) {
  const { stage, stepId, remainingMs, waiting, leader, openingBids, ...lot } = t;
  const result: AuctionResult = {
    ...lot,
    openingBids: openingBids!,
    bankCents: 0,
    compensationCents: 0,
    transfers: [],
  };
  if (leader) result.winner = leader;
  settle(s, result);
  (s.auctions ??= []).push(result);
  delete s.trade;
  delete s.shareDraw;
  if (!s.roundSeries) {
    s.phase = s.cellResult ? 'result' : 'before-roll';
    return;
  }
  // F30. Завершений лот зберігаємо до вкладеного добору. Його D20
  // ніколи не замінює чергу продавців основної серії.
  if (t.number) {
    s.roundSeries.completed = t.number;
    const draw = leader && shareDraw(s, t.company);
    if (draw) return beginAuction(s, draw);
  }
  if (s.roundSeries.completed === 1 && s.opening.order.length === 6) listLot(s, 2);
  else finishSeries(s);
}

function chooseNext(s: Session, t: Trade, after?: string) {
  const active = t.order.filter((id) => t.bids[id] && !t.passed.includes(id));
  if (active.length < 2) return closeLot(s, t);
  const index = after ? t.order.indexOf(after) + 1 : 0;
  const queue = [...t.order.slice(index), ...t.order.slice(0, index)];
  t.waiting = [queue.find((id) => active.includes(id) && id !== t.leader)!];
  t.stage = 'raise';
  t.stepId = randomUUID();
  t.remainingMs = bidMs;
}

function answer(s: Session, t: Trade, actor: string, amount: number) {
  if (t.stage === 'closed') {
    t.bids[actor] = amount;
    t.waiting = t.waiting.filter((id) => id !== actor);
    if (t.waiting.length) return;
    t.openingBids = { ...t.bids };
    for (const id of t.order) {
      if (id === t.seller) continue;
      if (!t.bids[id]) t.passed.push(id);
      else if (!t.leader || t.bids[id]! > t.bids[t.leader]!) t.leader = id;
    }
    chooseNext(s, t);
  } else {
    if (amount) {
      t.bids[actor] = amount;
      t.leader = actor;
    } else t.passed.push(actor);
    chooseNext(s, t, actor);
  }
}

export function minimumBid(t: AuctionView, actor: string) {
  return t.leader ? t.bids[t.leader]! + t.price * 100 : quantityFor(t, actor) * t.price * 100;
}

export function playAuction(
  s: Session,
  actor: string,
  intent: AuctionIntent,
  die = () => randomInt(1, 21),
) {
  const t = s.trade;
  if (
    !t ||
    t.stepId !== intent.stepId ||
    !t.waiting.includes(actor) ||
    s.phase !== (t.stage === 'draw' ? 'd20' : 'auction') ||
    t.remainingMs === 0
  )
    throw new InvalidAction();
  verifyHoldings(s, t);
  if (t.stage === 'draw') {
    if (intent.decision !== 'draw') throw new InvalidAction();
    return drawDie(s, t, actor, die());
  }
  if (t.stage === 'list') {
    if (
      intent.decision !== 'list' ||
      actor !== t.seller ||
      !Number.isSafeInteger(intent.quantity) ||
      intent.quantity < 20 ||
      intent.quantity > t.holdings[actor]!
    )
      throw new InvalidAction();
    t.quantity = intent.quantity;
    return openBidding(s, t);
  }
  if (intent.decision === 'pass') return answer(s, t, actor, 0);
  if (
    intent.decision !== 'bid' ||
    !Number.isSafeInteger(intent.amountCents) ||
    intent.amountCents < minimumBid(t, actor) ||
    intent.amountCents > s.players[actor]!.balanceCents
  )
    throw new InvalidAction();
  answer(s, t, actor, intent.amountCents);
}

// F28. Закриті відповіді стартують одночасно. Відповідь одного не
// перезапускає строки решти. Кожне підвищення має окремий інтервал.
export function expireBids(s: Session) {
  const t = s.trade!;
  verifyHoldings(s, t);
  for (const id of [...t.waiting]) answer(s, t, id, 0);
}

// До стратегій DEV-28 бот виставляє мінімальний пакет, пропонує мінімум
// у межах коштів та не підвищує. Перевірки ті самі, що й для людей.
export function auctionBot(s: Session, id: string) {
  const t = s.trade!;
  const base = { type: 'auction', stepId: t.stepId } as const;
  if (t.stage === 'draw') return playAuction(s, id, { ...base, decision: 'draw' });
  if (t.stage === 'list') return playAuction(s, id, { ...base, decision: 'list', quantity: 20 });
  const amountCents = minimumBid(t, id);
  if (t.stage === 'closed' && amountCents <= s.players[id]!.balanceCents)
    return playAuction(s, id, { ...base, decision: 'bid', amountCents });
  playAuction(s, id, { ...base, decision: 'pass' });
}
