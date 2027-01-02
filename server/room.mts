import { randomInt } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Opening, RoomAction, SessionStatus } from '../src/contracts/game-sync.ts';
import type { Data } from './db/actions.mts';
import { checkpoint, newClock, roster, type Seat, type Session } from './session.mts';
import { playAuction, restoreDraw } from './auction.mts';
import { newDeck } from './chance.mts';
import { eliminate } from './elimination.mts';
import { archiveGame } from './history.mts';
import { initialTurn, InvalidAction, playTurn } from './turn.mts';
export { InvalidAction };

export const companies = ['Мандри', 'Пульс', 'Вольт', 'Кадр', 'Висота', 'Байт'] as const;

export function drawOrder(ids: string[], die = () => randomInt(1, 7)): Opening {
  const rolls: Record<string, number[]> = {};
  // E04 / F05. Кожна нічия впливає лише на місця відповідної групи.
  function rank(group: string[]): string[] {
    const buckets: string[][] = Array.from({ length: 6 }, () => []);
    for (const id of group) {
      const value = die();
      (rolls[id] ??= []).push(value);
      buckets[6 - value]!.push(id);
    }
    return buckets.flatMap((tied) => (tied.length > 1 ? rank(tied) : tied));
  }
  const order = rank(ids);
  return { order, rolls, currentId: order[0]! };
}

function initialState(ids: string[], now: number): Data {
  const bank = Object.fromEntries(
    companies.map((name) => [name, { freeShares: 2000, directorId: null, index: null }]),
  );
  const players = Object.fromEntries(
    ids.map((id) => [
      id,
      {
        circle: 'inner',
        cell: 1,
        balanceCents: 2_000_000,
        debtCents: 0,
        image: 0,
        stock: 0,
        shares: Object.fromEntries(companies.map((name) => [name, 0])),
        tenders: [],
        positions: [],
        successfulDeals: 0,
        taxAttemptsUsed: 0,
        hasReachedOuter: false,
        skipTurn: false,
      },
    ]),
  );
  const opening = drawOrder(ids);
  return {
    players,
    bank,
    chanceDeck: newDeck(),
    opening,
    currentId: opening.currentId,
    round: 1,
    clock: newClock(now),
    ...initialTurn(),
  };
}

export function validAction(action: RoomAction, gameId: string) {
  if (
    !action ||
    action.gameId !== gameId ||
    typeof action.actionId !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(action.actionId) ||
    !Number.isSafeInteger(action.expectedVersion) ||
    action.expectedVersion < 0 ||
    typeof action.waitingId !== 'string' ||
    !action.waitingId
  )
    return false;
  switch (action.type) {
    case 'auction':
      return (
        action.waitingId === 'active' &&
        typeof action.stepId === 'string' &&
        !!action.stepId &&
        (action.decision === 'draw' ||
          action.decision === 'pass' ||
          (action.decision === 'list' &&
            Number.isSafeInteger(action.quantity) &&
            action.quantity >= 20) ||
          (action.decision === 'bid' &&
            Number.isSafeInteger(action.amountCents) &&
            action.amountCents > 0))
      );
    case 'sell-shares':
      return (
        action.waitingId === 'active' &&
        typeof action.stepId === 'string' &&
        !!action.stepId &&
        companies.some((name) => name === action.company) &&
        Number.isSafeInteger(action.quantity) &&
        action.quantity > 0
      );
    case 'set-stake':
    case 'roll':
    case 'choose-option':
    case 'confirm-result':
      return (
        action.waitingId === 'active' &&
        typeof action.stepId === 'string' &&
        action.stepId.length > 0 &&
        (action.type !== 'set-stake' || Number.isSafeInteger(action.stake)) &&
        (action.type !== 'choose-option' ||
          (typeof action.optionId === 'string' &&
            action.optionId.length > 0 &&
            (action.quantity === undefined ||
              (Number.isSafeInteger(action.quantity) && action.quantity > 0))))
      );
    case 'award-loss':
      return (
        action.confirmed === true &&
        typeof action.targetId === 'string' &&
        (action.reason === 'inactivity' || action.reason === 'absence')
      );
    case 'cancel-game':
    case 'surrender':
      return action.confirmed === true;
    case 'set-ready':
      return typeof action.ready === 'boolean';
    case 'remove':
      return typeof action.targetId === 'string';
    case 'add-bot':
    case 'leave':
      return true;
    case 'delete-room':
      return action.confirmed === true;
    default:
      return false;
  }
}

export async function changeRoom(
  client: PoolClient,
  state: Data,
  action: RoomAction,
  actorId: string,
  connection: (id: string) => string | undefined,
  now = Date.now(),
): Promise<{ state: Data; result: Data } | { deleted: true }> {
  const { gameId, waitingId } = action;
  if ((state['waitingId'] ?? 'active') !== waitingId) throw new InvalidAction();
  const {
    rows: [game],
  } = await client.query<{ status: SessionStatus }>(
    "SELECT status FROM games WHERE id=$1 AND status IN ('waiting','paused','active') FOR UPDATE",
    [gameId],
  );
  if (!game) throw new InvalidAction();
  const seats = await roster(client, gameId);
  const actor = seats.find((s) => s.id === actorId);
  const socket = connection(actorId);
  if (!actor || actor.bot_name !== null || !socket) throw new InvalidAction();
  const session = state as Session;
  if (session.winnerId && action.type !== 'confirm-result' && action.type !== 'set-ready')
    throw new InvalidAction();
  // F10. До старту діє тільки delete-room. Після старту зберігаємо
  // останній активний відрізок та результати разом із версією дії.
  if (action.type === 'cancel-game') {
    if (!actor.owner || !action.confirmed || game.status === 'waiting') throw new InvalidAction();
    await checkpoint(client, gameId, session, seats, now);
    return {
      state: await archiveGame(client, gameId, session, 'cancelled'),
      result: { waitingId, change: action.type },
    };
  }
  if (action.type === 'auction') {
    const { clock, trade } = session;
    if (
      game.status !== 'active' ||
      !trade ||
      clock.since === null ||
      (trade.remainingMs !== null && now >= clock.since + trade.remainingMs) ||
      seats.some((s) => s.bot_name === null && !connection(s.id))
    )
      throw new InvalidAction();
    await checkpoint(client, gameId, session, seats, now);
    playAuction(session, actorId, action);
    clock.idle[actorId] = 0;
    return {
      state,
      result: { change: action.type, stepId: action.stepId, decision: action.decision },
    };
  }
  if (
    action.type === 'roll' ||
    action.type === 'sell-shares' ||
    action.type === 'set-stake' ||
    action.type === 'choose-option' ||
    action.type === 'confirm-result'
  ) {
    const clock = session.clock;
    // F07. Граничний час перевіряємо навіть якщо виклик таймера ще чекає в черзі.
    if (
      game.status !== 'active' ||
      session.currentId !== actorId ||
      !clock ||
      clock.since === null ||
      now >= clock.since + clock.remainingMs ||
      seats.some((s) => s.bot_name === null && !connection(s.id))
    )
      throw new InvalidAction();
    await checkpoint(client, gameId, session, seats, now);
    playTurn(game.status, session, actorId, action);
    if (action.type === 'confirm-result' && session.winnerId)
      state = await archiveGame(client, gameId, session, 'director', session.winnerId);
    await client.query(
      'UPDATE games SET first_turn_at=clock_timestamp() WHERE id=$1 AND first_turn_at IS NULL',
      [gameId],
    );
    return {
      state,
      result: {
        change: action.type,
        stepId: action.stepId,
        ...(action.type === 'sell-shares'
          ? { company: action.company, quantity: action.quantity }
          : {}),
        ...(action.type === 'choose-option' && action.quantity !== undefined
          ? { quantity: action.quantity }
          : {}),
        ...(action.type === 'set-stake' ? { stake: action.stake } : {}),
        ...(action.type === 'choose-option' ? { optionId: action.optionId } : {}),
      },
    };
  }
  if (
    (game.status === 'active' && action.type !== 'surrender') ||
    (game.status === 'paused' && !['set-ready', 'surrender', 'award-loss'].includes(action.type)) ||
    (game.status === 'waiting' && ['surrender', 'award-loss'].includes(action.type))
  )
    throw new InvalidAction();
  if (action.type === 'award-loss' || action.type === 'surrender') {
    if (!session.clock || (action.type === 'award-loss' && game.status !== 'paused'))
      throw new InvalidAction();
    const finished = await eliminate(client, session, seats, actor, action, connection, now);
    if (finished || game.status === 'active')
      return { state: finished ?? state, result: { waitingId, change: action.type } };
  }
  const previous = state['ready'];
  if (
    previous !== undefined &&
    (!previous || typeof previous !== 'object' || Array.isArray(previous))
  )
    throw new InvalidAction();
  const entries: Data = { ...previous };
  switch (action.type) {
    case 'set-ready':
      if (action.ready && game.status === 'paused' && session.clock.inactiveId === actorId) {
        session.clock.idle[actorId] = 0;
        session.clock.inactiveId = null;
      }
      if (action.ready) entries[actorId] = { [waitingId]: socket };
      else delete entries[actorId];
      break;
    case 'delete-room':
      if (!actor.owner || !action.confirmed) throw new InvalidAction();
      await client.query('DELETE FROM games WHERE id=$1', [gameId]);
      return { deleted: true };
    case 'add-bot': {
      if (!actor.owner || seats.length >= 6) throw new InvalidAction();
      const seat = [1, 2, 3, 4, 5, 6].find((n) => !seats.some((s) => s.seat === n))!;
      const name = [1, 2, 3, 4, 5]
        .map((n) => 'Бот' + n)
        .find((label) => !seats.some((s) => s.bot_name === label))!;
      const added = await client.query<Seat>(
        'INSERT INTO game_participants(game_id,seat,bot_name) VALUES ($1,$2,$3) RETURNING id,seat,profile_id,bot_name,false AS owner',
        [gameId, seat, name],
      );
      seats.push(added.rows[0]!);
      break;
    }
    case 'remove':
    case 'leave': {
      if (action.type === 'remove' && !actor.owner) throw new InvalidAction();
      const target = action.type === 'leave' ? actorId : action.targetId;
      const index = seats.findIndex((s) => s.id === target && !s.owner);
      if (index < 0) throw new InvalidAction();
      await client.query('DELETE FROM game_participants WHERE game_id=$1 AND id=$2', [
        gameId,
        target,
      ]);
      seats.splice(index, 1);
      delete entries[target];
      break;
    }
  }
  // F04. Новий гість завжди без Ready. Видалення або додавання бота може завершити очікування.
  const allReady = seats.every((seat) => {
    if (seat.bot_name !== null) return true;
    const ready = entries[seat.id];
    const online = connection(seat.id);
    return (
      online &&
      ready &&
      typeof ready === 'object' &&
      !Array.isArray(ready) &&
      ready[waitingId] === online
    );
  });
  let next: Data = { ...state, ready: entries };
  if (game.status === 'waiting' && seats.length >= 2 && seats.length <= 6 && allReady) {
    // F05. Старт і остання зміна кімнати мають одну версію і фіксуються разом.
    next = initialState(
      seats.map((seat) => seat.id),
      now,
    );
    await client.query(
      "UPDATE games SET status='active',started_at=clock_timestamp() WHERE id=$1",
      [gameId],
    );
  }
  if (game.status === 'paused' && allReady) {
    // F06. Продовжуємо з того самого кроку без повторного жеребкування.
    delete next['ready'];
    delete next['waitingId'];
    session.clock.since = now;
    session.clock.reason = null;
    restoreDraw(next as Session);
    await client.query("UPDATE games SET status='active' WHERE id=$1", [gameId]);
  }
  const result: Data =
    action.type === 'set-ready'
      ? { waitingId, ready: action.ready }
      : { waitingId, change: action.type };
  return { state: next, result };
}
