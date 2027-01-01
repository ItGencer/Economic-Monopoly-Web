import { beginAuction, auctionView, type Trade } from './auction.mts';
import type { AuctionResult } from '../src/contracts/game-sync.ts';
import { randomInt, randomUUID } from 'node:crypto';
import { markets } from '../src/contracts/board.mts';
import type { ChanceCard, MarketOffer, ShareDraw } from '../src/contracts/game-sync.ts';
import {
  directorStop,
  directorOffer,
  offices,
  startAttempt,
  contest,
  finalRoll,
} from './director.mts';
import { drawChance } from './chance.mts';
import {
  buyShares,
  buyTender,
  clientStop,
  companyStop,
  payTender,
  sellShares,
  settleClient,
  shareDraw,
  startClientSale,
  tenderOwner,
  type ClientRoll,
} from './market.mts';
import type {
  Circle,
  DirectorStep,
  FinalScore,
  Movement,
  SessionStatus,
  TurnIntent,
  TurnPhase,
  TurnView,
} from '../src/contracts/game-sync.ts';
import { move, collectTenders, landing } from './movement.mts';
import { afterPayment, dealStep, decideInner, innerOffer, type InnerStep } from './inner.mts';
import { bankPayment, canExit } from './accounting.mts';
import { assessTax, settleTax, taxOffer } from './tax.mts';
import { buyImage, imageOffer, type ImagePurchase } from './image.mts';
import type { Data } from './db/actions.mts';
import type { Session } from './session.mts';

export class InvalidAction extends Error {}
export const turnInterval = 120_000;

type Option = {
  id: string;
  label: string;
  enabled: boolean;
  effects: Data;
  result: string;
  purchase?: ImagePurchase;
  reason?: string;
};
type Offer = {
  id: string;
  title: string;
  mandatory: boolean;
  applied: boolean;
  options: Option[];
  inner?: InnerStep;
  director?: DirectorStep;
  market?: MarketOffer;
  tax?: NonNullable<TurnView['tax']>;
  stockAdded?: number;
};
type CellResult = {
  contest?: ReturnType<typeof contest>['contest'];
  finalScore?: FinalScore;
  card?: ChanceCard;
  clientResult?: ReturnType<typeof settleClient>['clientResult'];
  id: string;
  message: string;
  choice: string | null;
  taxResult?: NonNullable<ReturnType<typeof settleTax>>['taxResult'];
};
export type TurnState = {
  winnerId?: string;
  trade?: Trade;
  auctions?: AuctionResult[];
  roundSeries?: {
    round: number;
    order: string[];
    eventId?: string;
    companies?: Record<string, string>;
    rolls?: Record<string, number[]>;
    completed?: 1 | 2;
  };
  lastSeriesRound?: number;
  sale?: string;
  tenderPayment?: { owner: string; receipt: string };
  shareDraw?: ShareDraw;
  clientRoll?: ClientRoll;
  rollId?: string;
  round?: number;
  movement?: Movement;
  luckyBonus?: boolean;
  skipped?: string[];
  phase: TurnPhase;
  bonusTurn: boolean;
  extraTurn: boolean;
  pending?: Offer;
  cellResult?: CellResult;
};
export type TurnRecord = TurnState & {
  currentId: string;
  actorCircle?: Circle;
  skipTurn?: boolean;
};

export function initialTurn(): TurnState {
  return { phase: 'before-roll', bonusTurn: false, extraTurn: false, rollId: randomUUID() };
}

// S01. Без активної сесії не можна змінювати навіть збережену фазу бота.
function canPlay(status: SessionStatus, state: TurnRecord, actor: string) {
  return status === 'active' && state.currentId === actor;
}

// E05. Джерело дозволів — записані фаза, ID кроку і доступність варіантів.
// Наслідки, закриті ставки та майбутні результати не входять до проєкції.
export function projectTurn(
  status: SessionStatus,
  state: TurnRecord,
  actor: string,
): TurnView | null {
  if (status !== 'active' && status !== 'paused') return null;
  const view: TurnView = {
    ...(state.movement && { movement: state.movement }),
    ...(state.luckyBonus && { luckyBonus: true }),
    ...(state.skipped?.length && { skipped: state.skipped }),
    phase: state.phase ?? 'before-roll',
    bonus: !!state.bonusTurn,
    allowed: [],
  };
  if (state.shareDraw) view.shareDraw = state.shareDraw;
  if (state.winnerId) view.winnerId = state.winnerId;
  if (state.trade) view.auction = auctionView(state.trade, actor);
  if (state.auctions?.length) view.auctions = state.auctions;
  if (!canPlay(status, state, actor)) return view;
  if (state.sale) view.sale = state.sale;
  if (state.tenderPayment) view.recipientId = state.tenderPayment.owner;
  if (state.clientRoll)
    view.result =
      'Продаж ' +
      state.clientRoll.quantity +
      ' од. Ваш D20 — ' +
      state.clientRoll.playerDie +
      '. Очікуємо кидок банку.';
  if (state.shareDraw && state.cellResult) view.result = state.cellResult.message;
  if (view.phase === 'before-roll' && (!state.skipTurn || state.bonusTurn)) {
    view.allowed.push({
      label: state.actorCircle === 'outer' ? 'Кинути кубики · 2D6' : 'Кинути кубик · 1D6',
      intent: { type: 'roll', stepId: state.rollId ?? 'initial' },
    });
  }
  const { pending, cellResult } = state;
  if (state.phase === 'director-roll' && pending?.director) view.director = pending.director;
  if (state.phase === 'offer' && pending && !pending.applied) {
    view.prompt = pending.title;
    if (pending.director) view.director = pending.director;
    if (pending.market) view.market = pending.market;
    if (pending.tax) view.tax = pending.tax;
    const step = pending.inner;
    if (step?.kind === 'deal') view.deal = step.deal;
    if (step?.kind === 'exit') {
      view.firstExit = true;
      view.result = step.receipt.message;
      if (step.receipt.card) view.card = step.receipt.card;
    }
    if (step?.kind === 'bet') {
      view.casinoStake = step.stake;
      for (let stake = 100; stake <= 2000; stake += 100) {
        view.allowed.push({
          label: stake.toLocaleString('uk-UA'),
          intent: { type: 'set-stake', stepId: pending.id, stake },
        });
      }
    }
    for (const option of pending.options) {
      if (!option.enabled && option.reason)
        (view.blocked ??= []).push({ label: option.label, reason: option.reason });
      if (option.enabled)
        view.allowed.push({
          label: option.label,
          intent: { type: 'choose-option', stepId: pending.id, optionId: option.id },
        });
    }
  }
  if (state.phase === 'result' && cellResult) {
    view.result = cellResult.message;
    if (cellResult.finalScore) view.finalScore = cellResult.finalScore;
    if (cellResult.card) view.card = cellResult.card;
    view.allowed.push({
      label:
        cellResult.taxResult && cellResult.choice === 'zero'
          ? 'Завершити без списання'
          : 'Підтвердити ознайомлення',
      intent: { type: 'confirm-result', stepId: cellResult.id },
    });
  }
  return view;
}

export function clearTurn(state: Data) {
  for (const key of [
    'phase',
    'pending',
    'turn',
    'cellResult',
    'clientRoll',
    'shareDraw',
    'trade',
    'roundSeries',
    'sale',
    'tenderPayment',
    'bonusTurn',
    'extraTurn',
    'rollId',
    'movement',
    'luckyBonus',
    'skipped',
  ])
    delete state[key];
}

// F30. Перед новим раундом перевіряємо розподіл контролю тільки після всіх бонусів.
function sixOwners(state: Session) {
  const ids = state.opening.order;
  if (ids.length !== 6) return false;
  const owners = new Set<string>();
  for (const name of Object.keys(state.bank)) {
    const owner = ids.find((id) => (state.players[id]!.shares[name] ?? 0) >= 1020);
    if (owner) owners.add(owner);
  }
  return owners.size === 6;
}

export function nextTurn(state: Session, next: string, bonus = false, removedFirst = false) {
  const lucky = bonus && state.movement?.lucky;
  clearTurn(state);
  state.clock.remainingMs = turnInterval;
  Object.assign(state, initialTurn());
  state.bonusTurn = bonus;
  if (lucky) state.luckyBonus = true;
  const order = state.opening.order;
  // F11. Пропуски обробляємо в одній транзакції, навіть коли відпочивають усі.
  for (;;) {
    if (!bonus && !removedFirst && next === order[0]) {
      const round = state.round ?? 1;
      if (sixOwners(state) && state.lastSeriesRound !== round) {
        state['roundSeries'] = { round, order: [...order] };
        beginAuction(state);
        return;
      }
      state.round = round + 1;
    }
    state.currentId = next;
    if (bonus || !state.players[next]!.skipTurn) return;
    state.players[next]!.skipTurn = false;
    (state.skipped ??= []).push(next);
    removedFirst = false;
    next = following(state);
  }
}

export function finishTurn(state: Session, confirmed: boolean) {
  const bonus = confirmed && state.extraTurn;
  nextTurn(state, bonus ? state.currentId : following(state), bonus);
}

function following(state: Session) {
  const order = state.opening.order;
  return order[(order.indexOf(state.currentId) + 1) % order.length]!;
}

// S02. Лише серверні правила руху й торгів можуть відкрити крок клітинки.
// З браузера не приймаємо ні фазу призначення, ні ознаку дубля.
export function advancePhase(
  status: SessionStatus,
  state: Session,
  actor: string,
  event: 'move' | 'land' | 'draw-order' | 'auction' | 'settled' | 'skip',
) {
  if (!canPlay(status, state, actor)) throw new InvalidAction();
  switch (event) {
    case 'move':
      if (state.phase !== 'before-roll') throw new InvalidAction();
      state.phase = 'movement';
      break;
    case 'land':
      if (state.phase !== 'movement') throw new InvalidAction();
      state.phase = 'cell';
      break;
    case 'draw-order':
      if (state.phase !== 'cell') throw new InvalidAction();
      state.phase = 'd20';
      break;
    case 'auction':
      if (state.phase !== 'cell' && state.phase !== 'd20') throw new InvalidAction();
      state.phase = 'auction';
      break;
    case 'settled':
      if (state.phase !== 'auction' && state.phase !== 'd20') throw new InvalidAction();
      state.phase = 'cell';
      break;
    case 'skip':
      if (state.phase !== 'skip' || state.bonusTurn) throw new InvalidAction();
      state.players[actor]!['skipTurn'] = false;
      nextTurn(state, following(state));
      break;
  }
}

export function openOffer(
  status: SessionStatus,
  state: Session,
  actor: string,
  offer: Pick<
    Offer,
    'title' | 'options' | 'mandatory' | 'inner' | 'stockAdded' | 'tax' | 'market' | 'director'
  >,
) {
  if (
    !canPlay(status, state, actor) ||
    state.phase !== 'cell' ||
    !offer.options.some((o) => o.enabled) ||
    new Set(offer.options.map((o) => o.id)).size !== offer.options.length
  )
    throw new InvalidAction();
  state.pending = { ...offer, id: randomUUID(), applied: false };
  state.phase = 'offer';
}

function movementResult(state: Session, message: string, added = 0) {
  return [
    added ? 'Товарний запас за тендери +' + added + '.' : '',
    message,
    state.extraTurn ? 'Дубль! Підтвердьте результат вчасно для додаткового ходу.' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

function saveResult(state: Session, message: string, choice: string | null) {
  state.cellResult = { id: randomUUID(), message, choice };
  state.phase = 'result';
}

export function recordCellResult(
  status: SessionStatus,
  state: Session,
  actor: string,
  message: string,
) {
  if (!canPlay(status, state, actor) || state.phase !== 'cell') throw new InvalidAction();
  saveResult(state, message, null);
}

function finishTax(
  state: Session,
  tax: NonNullable<TurnView['tax']>,
  stopId: string,
  choice: string,
  added: number,
  draw?: () => number,
) {
  const result = settleTax(state.players[state.currentId]!, tax, stopId, choice, draw);
  if (!result) throw new InvalidAction();
  state.cellResult = {
    id: randomUUID(),
    ...result,
    message: movementResult(state, result.message, added),
  };
  state.phase = 'result';
}

function checkControl(s: Session, name: string) {
  const draw = shareDraw(s, name);
  if (draw) {
    // F27. Не закриваємо результат зупинки та зберігаємо право на дубль.
    beginAuction(s, draw);
  }
}
function openMarket(s: Session, market: MarketOffer, added: number) {
  const option = (id: string, label: string) => ({
    id,
    label,
    enabled: true,
    effects: {},
    result: '',
  });
  const primary =
    market.kind === 'client'
      ? option('sell-stock', 'Продати й кинути кубики')
      : market.kind === 'company'
        ? option('buy-shares', 'Купити')
        : option('buy-tender', 'Купити тендер');
  const title = market.kind === 'client' ? 'Продаж товару' : market.name;
  openOffer('active', s, s.currentId, {
    title,
    market,
    stockAdded: added,
    mandatory: true,
    options: [primary, option('decline', 'Відмовитися')],
  });
}

function marketStop(s: Session, type: 'company' | 'tender' | 'client', added: number) {
  const p = s.players[s.currentId]!;
  const done = (message: string) => saveResult(s, movementResult(s, message, added), null);
  if (type === 'client') {
    const offer = clientStop(p);
    if (!offer.limit)
      return done(
        'Індекс клієнта ' +
          offer.index +
          '. Імідж ' +
          offer.image +
          '. Запас 0. Продаж недоступний.',
      );
    return openMarket(s, offer, added);
  }
  if (type === 'company') {
    const offer = companyStop(s);
    if (offer.limit) return openMarket(s, offer, added);
    done(
      '«' +
        offer.name +
        '». Пакет ' +
        offer.held +
        ' (' +
        (offer.held / 20).toLocaleString('uk-UA') +
        '%). Товар ' +
        offer.price / 10 +
        ' за одиницю. Запас +' +
        offer.stockAdded +
        ', тепер ' +
        offer.stock +
        '. ' +
        (offer.free ? 'Бракує коштів на акцію.' : 'У банку немає вільних акцій.'),
    );
    checkControl(s, offer.name);
    return;
  }
  const [name, price, , code] = markets[p.cell]!;
  const owner = tenderOwner(s, name, code!);
  if (owner === s.currentId) return done('Власний тендер «' + name + '». Запас ' + p.stock + '.');
  if (owner) return done(payTender(s, owner, name, price));
  if (p.balanceCents < price * 100)
    return done(
      'Тендер «' + name + '» коштує ' + price + '. Приріст запасу +' + price + '. Бракує коштів.',
    );
  openMarket(s, { kind: 'tender', name, price }, added);
}

// E05 / F23. Перший кидок уже збережено. Після паузи завершуємо лише кидок банку.
export function finishClientSale(s: Session, draw?: () => number) {
  if (s.phase !== 'client-roll' || !s.clientRoll) throw new InvalidAction();
  const outcome = settleClient(s.players[s.currentId]!, s.clientRoll, draw);
  s.cellResult = {
    id: randomUUID(),
    choice: 'sell-stock',
    clientResult: outcome.clientResult,
    message: movementResult(s, outcome.message, s.pending?.stockAdded),
  };
  delete s.clientRoll;
  s.phase = 'result';
}

// E05 / F25. Кидок банку завершує саме збережену спробу. Після паузи
// не змінюємо індекс і не перекидаємо кубик гравця.
export function finishDirector(s: Session, die?: () => number) {
  const step = s.pending?.director;
  if (
    s.phase !== 'director-roll' ||
    step?.kind !== 'roll' ||
    step.playerDie === undefined ||
    !offices(s).companies.includes(step.company)
  )
    throw new InvalidAction();
  const result = contest(s, { ...step, playerDie: step.playerDie }, die);
  s.cellResult = {
    id: randomUUID(),
    choice: 'attempt',
    contest: result.contest,
    message: movementResult(s, result.message, s.pending?.stockAdded),
  };
  s.phase = 'result';
}

function decideDirector(s: Session, step: DirectorStep, choice: string, die?: () => number) {
  const pending = s.pending!;
  const player = s.players[s.currentId]!;
  const { companies, cards } = offices(s);
  const added = pending.stockAdded ?? 0;
  const offer = (next: DirectorStep) => {
    s.phase = 'cell';
    openOffer('active', s, s.currentId, { ...directorOffer(next), stockAdded: added });
  };
  if (choice === 'decline') {
    pending.applied = true;
    saveResult(
      s,
      movementResult(s, 'Ви відмовилися від спроби. Посади й імідж не змінилися.', added),
      choice,
    );
    return;
  }
  if (step.kind === 'select') {
    if (!companies.includes(choice)) throw new InvalidAction();
    return offer({ kind: 'confirm', company: choice, image: player.image });
  }
  if (step.kind === 'final') {
    if (
      companies.length ||
      cards.length !== step.cards.length ||
      cards.some((c, i) => c.company !== step.cards[i]!.company || c.index !== step.cards[i]!.index)
    )
      throw new InvalidAction();
    const finalScore = finalRoll(s, step.cards, die);
    pending.applied = true;
    if (finalScore.won) {
      s.winnerId = s.currentId;
      s.extraTurn = false;
    }
    const message = finalScore.won
      ? 'Ви стали генеральним директором і перемогли!'
      : 'Менше 51 бала. Усі посади втрачено. Ваші акції збережено.';
    s.cellResult = {
      id: randomUUID(),
      choice,
      finalScore,
      message: movementResult(s, message, added),
    };
    s.phase = 'result';
    return;
  }
  if (!companies.includes(step.company) || step.image !== player.image) throw new InvalidAction();
  if (step.kind === 'confirm') return offer(startAttempt(step, die));
  step.playerDie = die ? die() : randomInt(1, 7);
  pending.applied = true;
  s.phase = 'director-roll';
}

// F07. Ручний та автоматичний вибір застосовують той самий збережений варіант.
export function resolveOption(
  state: Session,
  option: Option,
  die?: () => number,
  quantity?: number,
) {
  const pending = state.pending;
  if (
    state.phase !== 'offer' ||
    !pending ||
    pending.applied ||
    !option.enabled ||
    !pending.options.includes(option)
  )
    throw new InvalidAction();
  const player = state.players[state.currentId]!;
  const market = pending.market;
  if (pending.director) return decideDirector(state, pending.director, option.id, die);
  if (market) {
    let message: string | null = 'Ви відмовилися.';
    if (option.id !== 'decline') {
      if (market.kind === 'client') {
        const roll = startClientSale(player, market, quantity, die);
        if (!roll) throw new InvalidAction();
        pending.applied = true;
        state.clientRoll = roll;
        state.phase = 'client-roll';
        return;
      }
      message =
        market.kind === 'company' ? buyShares(state, market, quantity) : buyTender(state, market);
      if (!message) throw new InvalidAction();
    }
    pending.applied = true;
    if (market.kind === 'company')
      message += ' Приріст запасу +' + market.stockAdded + '. Запас ' + player.stock + '.';
    saveResult(state, movementResult(state, message, pending.stockAdded), option.id);
    if (market.kind === 'company') checkControl(state, market.name);
    return;
  }
  if (pending.tax) {
    finishTax(state, pending.tax, pending.id, option.id, pending.stockAdded ?? 0, die);
    pending.applied = true;
    return;
  }
  if (pending.inner) {
    if (pending.inner.kind === 'exit' && !canExit(player)) throw new InvalidAction();
    const decision = decideInner(player, pending.inner, option.id, die);
    pending.applied = true;
    if ('kind' in decision) {
      // E05. Новий ID відокремлює згоду від ставки, а виплату від вибору виходу.
      state.phase = 'cell';
      openOffer('active', state, state.currentId, innerOffer(decision));
    } else {
      state.cellResult = { id: randomUUID(), ...decision };
      state.phase = 'result';
    }
    return;
  }
  // F18. Ціна й приріст беруться лише зі збереженої пропозиції. Повторно перевіряємо межі перед оплатою.
  const message = option.purchase ? buyImage(player, option.purchase) : option.result;
  if (message === null) throw new InvalidAction();
  if (!option.purchase) Object.assign(player, option.effects);
  pending.applied = true;
  saveResult(
    state,
    pending.stockAdded !== undefined ? movementResult(state, message, pending.stockAdded) : message,
    option.id,
  );
}

export function archiveResult(state: Session, decision: 'confirmed' | 'timeout') {
  if (state.cellResult)
    state['lastResult'] = { ...state.cellResult, participantId: state.currentId, decision };
}

export function autoOption(state: Session, draw = (count: number) => randomInt(count)) {
  const pending = state.pending!;
  const options = pending.options.filter((o) => o.enabled);
  const option = options.length === 1 ? options[0]! : options[draw(options.length)]!;
  const market = pending.market;
  const quantity =
    option.id !== 'decline' && market && market.kind !== 'tender'
      ? 1 + draw(market.limit)
      : undefined;
  resolveOption(state, option, undefined, quantity);
  return option.id;
}

export function playTurn(
  status: SessionStatus,
  state: Session,
  actor: string,
  intent: TurnIntent,
  die?: () => number,
  chanceDraw?: (limit: number) => number,
) {
  const player = state.players[actor];
  if (!player) throw new InvalidAction();
  const view = projectTurn(
    status,
    { ...state, actorCircle: player.circle, skipTurn: player.skipTurn },
    actor,
  );
  if (intent.type === 'sell-shares') {
    if (
      player.skipTurn ||
      !view?.allowed.some((a) => a.intent.type === 'roll' && a.intent.stepId === intent.stepId)
    )
      throw new InvalidAction();
    const before = player.circle;
    const message = sellShares(state, intent.company, intent.quantity);
    if (!message) throw new InvalidAction();
    // F12. Замінюємо ID до кидка навіть за часткового продажу. Старий запит не повторить викуп.
    state.rollId = randomUUID();
    if (before !== player.circle) {
      delete state.sale;
      saveResult(state, message, 'sell-shares');
    } else state.sale = message;
    state.clock.idle[actor] = 0;
    state.clock.remainingMs = turnInterval;
    return;
  }
  if (
    !view?.allowed.some(
      ({ intent: allowed }) =>
        allowed.stepId === intent.stepId &&
        (allowed.type !== 'set-stake' ||
          (intent.type === 'set-stake' && intent.stake === allowed.stake)) &&
        (allowed.type !== 'choose-option'
          ? intent.type === allowed.type
          : intent.type === 'choose-option' && allowed.optionId === intent.optionId),
    )
  )
    throw new InvalidAction();
  if (intent.type === 'roll') {
    delete state.auctions;
    delete state.sale;
    advancePhase(status, state, actor, 'move');
    const movement = move(state, die);
    state.movement = movement;
    const added = collectTenders(state, movement);
    advancePhase(status, state, actor, 'land');
    // F14. Дії відкриває лише зупинка. Поповнення за власні тендери вже враховане.
    if (
      movement.cellType === 'company' ||
      movement.cellType === 'client' ||
      movement.cellType === 'tender'
    ) {
      marketStop(state, movement.cellType, added);
    } else if (movement.cellType === 'director') {
      const step = directorStop(state);
      if (step) openOffer(status, state, actor, { ...directorOffer(step), stockAdded: added });
      else
        recordCellResult(
          status,
          state,
          actor,
          movementResult(
            state,
            'Доступних посад немає. Для фінальної спроби потрібно щонайменше дві чинні картки директора.',
            added,
          ),
        );
    } else if (movement.cellType === 'tax') {
      const tax = assessTax(player);
      if (tax.totalCents === 0) finishTax(state, tax, randomUUID(), 'zero', added);
      else openOffer(status, state, actor, { ...taxOffer(tax), stockAdded: added });
    } else if (movement.cellType === 'deal' || movement.cellType === 'casino') {
      openOffer(
        status,
        state,
        actor,
        innerOffer(movement.cellType === 'deal' ? dealStep(player.image) : { kind: 'casino' }),
      );
    } else if (movement.cellType === 'image' || movement.cellType === 'ad') {
      openOffer(status, state, actor, {
        ...imageOffer(player, movement.cellType),
        stockAdded: added,
      });
    } else if (movement.cellType === 'bank' || movement.cellType === 'chance') {
      // F17 / F20. Платіж відбувається до вибору виходу. Обидва кроки
      // показують ту саму квитанцію, навіть після відновлення з БД.
      const payment =
        movement.cellType === 'chance'
          ? drawChance(state, chanceDraw)
          : { message: bankPayment(player) };
      const decision = afterPayment(player, {
        ...payment,
        choice: movement.cellType,
        message: movementResult(state, payment.message, added),
      });
      if ('kind' in decision) openOffer(status, state, actor, innerOffer(decision));
      else {
        state.cellResult = { id: randomUUID(), ...decision };
        state.phase = 'result';
      }
    } else {
      recordCellResult(
        status,
        state,
        actor,
        movementResult(state, landing(state, movement), added),
      );
    }
  } else if (intent.type === 'set-stake') {
    const pending = state.pending;
    if (pending?.inner?.kind !== 'bet') throw new InvalidAction();
    pending.inner.stake = intent.stake;
    pending.id = randomUUID();
  } else if (intent.type === 'choose-option') {
    const option = state.pending!.options.find((o) => o.id === intent.optionId)!;
    resolveOption(state, option, die, intent.quantity);
  } else {
    // E07.9. Ознайомлення лише закриває результат, виплата вже відбулася.
    archiveResult(state, 'confirmed');
    if (!state.winnerId) finishTurn(state, true);
  }
  state.clock.idle[actor] = 0;
  state.clock.remainingMs = turnInterval;
}
