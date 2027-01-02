import { randomInt, randomUUID } from 'node:crypto';
import { auctionView, expireBids, playAuction } from './auction.mts';
import { botAuction, botTurn, type Difficulty } from './bot.mts';
import { archiveGame } from './history.mts';
import type { ChanceDeck } from './chance.mts';
import type { Pool, PoolClient } from 'pg';
import type { Circle, Opening, SessionView } from '../src/contracts/game-sync.ts';
import { recordAction, type Data } from './db/actions.mts';
import { transaction } from './db/postgres.mts';
import {
  finishTurn,
  autoOption,
  finishClientSale,
  finishDirector,
  archiveResult,
  turnInterval,
  type TurnState,
  playTurn,
} from './turn.mts';

export type Seat = {
  id: string;
  seat: number;
  bot_name: string | null;
  owner: boolean;
  profile_id: string | null;
};
export type Clock = {
  since: number | null;
  remainingMs: number;
  idle: Record<string, number>;
  offline: Record<string, { since: number; eligibleAt: number }>;
  reason: SessionView['reason'];
  inactiveId: string | null;
};
type Assets = Data & {
  circle: Circle;
  cell: number;
  skipTurn: boolean;
  image: number;
  balanceCents: number;
  debtCents: number;
  successfulDeals: number;
  taxAttemptsUsed: number;
  hasReachedOuter: boolean;
  stock: number;
  shares: Record<string, number>;
  tenders: string[];
  positions: string[];
};
export type Session = Data &
  TurnState & {
    opening: Opening;
    chanceDeck?: ChanceDeck;
    currentId: string;
    clock: Clock;
    players: Record<string, Assets>;
    bank: Record<
      string,
      {
        freeShares: number;
        directorId: string | null;
        index: number | null;
        retryAuction?: boolean;
      }
    >;
    ready?: Record<string, Record<string, string>>;
    waitingId?: string;
  };
export function newClock(now: number): Clock {
  return {
    since: now,
    remainingMs: turnInterval,
    idle: {},
    offline: {},
    reason: null,
    inactiveId: null,
  };
}

export async function roster(client: PoolClient, id: string) {
  const result = await client.query<Seat>(
    `SELECT m.id,m.seat,m.profile_id,m.bot_name,m.profile_id IS NOT DISTINCT FROM g.owner_id AS owner
 FROM game_participants m JOIN games g ON m.game_id=g.id WHERE g.id=$1 AND m.eliminated_at IS NULL ORDER BY seat`,
    [id],
  );
  return result.rows;
}

export function turnTimed(phase: unknown, human: boolean) {
  // F07. Ставки матимуть окремі строки, у жеребкуванні акціонерів відліку немає.
  return human && phase !== 'auction' && phase !== 'd20';
}
function timed(state: Session, seats: Seat[]) {
  return turnTimed(
    state['phase'],
    seats.some((s) => s.id === state.currentId && s.bot_name === null),
  );
}

// E05. Зберігаємо тільки активні відрізки. Час очікування не входить у жоден із них.
export async function checkpoint(
  client: PoolClient,
  id: string,
  state: Session,
  seats: Seat[],
  now: number,
) {
  const clock = state.clock;
  if (clock.since === null) return;
  const elapsed = Math.max(0, now - clock.since);
  if (state.trade && state.trade.remainingMs !== null)
    state.trade.remainingMs = Math.max(0, state.trade.remainingMs - elapsed);
  if (timed(state, seats)) {
    const used = Math.min(clock.remainingMs, elapsed);
    clock.remainingMs -= used;
    clock.idle[state.currentId] = (clock.idle[state.currentId] ?? 0) + used;
  }
  clock.since = now;
  await client.query('UPDATE games SET active_ms=active_ms+$2 WHERE id=$1', [id, elapsed]);
}

export function expireTurn(state: Session, draw = (count: number) => randomInt(count)) {
  const { currentId, clock } = state;
  let choice = null;
  // F07. Згода може відкрити парність або вибір переходу. Завершуємо
  // обов'язкові рішення в тій самій транзакції без нового інтервалу.
  while (state.phase === 'offer' && state.pending?.mandatory && !state.pending.applied) {
    choice = autoOption(state, draw);
  }
  if (state.phase === 'client-roll') finishClientSale(state);
  if (state.phase === 'director-roll') finishDirector(state);
  state['lastTimeout'] = { participantId: currentId, choice, extraTurn: false };
  if (state.shareDraw) {
    state.extraTurn = false;
    return;
  }
  archiveResult(state, 'timeout');
  if (state.winnerId) return;
  finishTurn(state, false);
  if ((clock.idle[currentId] ?? 0) >= 600_000) clock.inactiveId = currentId;
}

type Event = { type: 'connect' | 'disconnect' | 'activity'; actor: string } | { type: 'tick' };
export function sessionEvent(
  pool: Pool,
  gameId: string,
  event: Event,
  now: number,
  online: (id: string) => boolean,
) {
  return transaction(pool, async (client) => {
    const {
      rows: [row],
    } = await client.query<{
      state: Session;
      version: number;
      status: string;
      bot_difficulty: Difficulty;
    }>(
      `SELECT v.state,v.version,g.status,g.bot_difficulty FROM game_versions v JOIN games g ON v.game_id=g.id
 WHERE g.id=$1 AND g.status IN ('active','paused') FOR UPDATE OF v,g`,
      [gameId],
    );
    if (!row?.state.opening) return false;
    const { state, status } = row;
    const seats = await roster(client, gameId);
    const humans = seats.filter((s) => s.bot_name === null);
    if (event.type !== 'tick' && !humans.some((s) => s.id === event.actor)) return false;
    const clock = (state.clock ??= newClock(now));
    const active = status === 'active';
    // F06. Після аварійної зупинки розрив міг не потрапити до БД.
    // Нове з’єднання в active відновлює останній запис без відліку простою сервера.
    const recovery = active && event.type === 'connect';
    if (recovery) clock.since = null;
    const due =
      active &&
      clock.since !== null &&
      timed(state, seats) &&
      now >= clock.since + clock.remainingMs;
    // S01 / E07.10. Кожний крок проходить нову перевірку після блокування
    // версії. Уже запланований виклик не може продовжити гру на паузі.
    const tick = event.type === 'tick' && active && clock.since !== null;
    const botStep =
      tick &&
      !state.trade &&
      seats.some((s) => s.id === state.currentId && s.bot_name !== null) &&
      (state.phase === 'before-roll' || state.phase === 'offer' || state.phase === 'result');
    const botConfirm = botStep && state.phase === 'result';
    const bankStep = tick && (state.phase === 'client-roll' || state.phase === 'director-roll');
    const trade = state.trade;
    const bidDue =
      active &&
      clock.since !== null &&
      trade &&
      trade.remainingMs !== null &&
      now >= clock.since + trade.remainingMs;
    const botBid = tick
      ? trade?.waiting.find((id) => seats.some((seat) => seat.id === id && seat.bot_name !== null))
      : undefined;
    if (event.type === 'tick' && !due && !botStep && !bankStep && !bidDue && !botBid) return false;
    if (
      event.type === 'activity' &&
      (!active ||
        !online(event.actor) ||
        (!due && (trade || event.actor !== state.currentId) && !clock.idle[event.actor]))
    )
      return false;
    const missing = humans.filter((s) =>
      event.type === 'disconnect' ? s.id === event.actor : !online(s.id),
    );
    const returned = event.type === 'connect' && clock.offline[event.actor];
    if (
      !active &&
      event.type === 'connect' &&
      !returned &&
      !missing.some((s) => !clock.offline[s.id])
    )
      return false;
    await checkpoint(client, gameId, state, seats, now);
    if (bidDue) expireBids(state);
    else if (botBid && !missing.length) {
      const intent = botAuction(
        auctionView(trade!, botBid),
        botBid,
        state.players[botBid]!.balanceCents,
        row.bot_difficulty,
      );
      playAuction(state, botBid, intent);
    }
    if (bankStep && !missing.length) {
      if (state.phase === 'director-roll') finishDirector(state);
      else finishClientSale(state);
    }
    if (botStep && !missing.length) {
      const actor = state.currentId;
      const intent = botTurn(state, actor, state.players[actor]!, row.bot_difficulty);
      playTurn('active', state, actor, intent);
      if (intent.type === 'roll' || intent.type === 'sell-shares') {
        await client.query(
          'UPDATE games SET first_turn_at=clock_timestamp() WHERE id=$1 AND first_turn_at IS NULL',
          [gameId],
        );
      }
    }
    if (due) expireTurn(state);
    if (event.type === 'activity' && !due) {
      clock.idle[event.actor] = 0;
      if (!trade && event.actor === state.currentId) clock.remainingMs = turnInterval;
    }
    if (event.type === 'connect') delete clock.offline[event.actor];
    for (const person of missing) {
      if (clock.offline[person.id]) continue;
      // F08. Десятий місцевий день може бути через 239 або 241 годину.
      const {
        rows: [deadline],
      } = await client.query<{ ms: number }>(
        `SELECT extract(epoch FROM
 (((to_timestamp($1/1000.0) AT TIME ZONE 'Europe/Kyiv')+interval '10 days') AT TIME ZONE 'Europe/Kyiv'))::float8*1000 AS ms`,
        [now],
      );
      clock.offline[person.id] = { since: now, eligibleAt: Math.round(deadline!.ms) };
      if (state.ready) delete state.ready[person.id];
    }
    let saved: Data = state;
    if (state.winnerId && (due || (botConfirm && !missing.length))) {
      saved = await archiveGame(client, gameId, state, 'director', state.winnerId);
    } else if (active && (recovery || missing.length || clock.inactiveId)) {
      clock.since = null;
      clock.reason = clock.inactiveId ? 'inactivity' : 'disconnect';
      state.waitingId = randomUUID();
      state.ready = {};
      await client.query("UPDATE games SET status='paused' WHERE id=$1", [gameId]);
    }
    await recordAction(
      client,
      {
        gameId,
        actorId: event.type === 'tick' ? 'server' : event.actor,
        actionId: 'system:' + randomUUID(),
        expectedVersion: row.version,
      },
      {
        state: saved,
        result: { event: event.type, ...(due ? { timeout: state['lastTimeout']! } : {}) },
      },
    );
    return true;
  });
}
