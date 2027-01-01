import { finishSeries } from './auction.mts';
import type { PoolClient } from 'pg';
import type { RoomAction } from '../src/contracts/game-sync.ts';
import { checkpoint, type Session, type Seat } from './session.mts';
import { clearTurn, InvalidAction, nextTurn } from './turn.mts';

const reasons = {
  surrender: 'Добровільна здача',
  inactivity: 'Бездіяльність без повторного Ready',
  absence: 'Відсутність 10 календарних днів або довше',
};

export async function eliminate(
  client: PoolClient,
  state: Session,
  seats: Seat[],
  actor: Seat,
  action: Extract<RoomAction, { type: 'award-loss' | 'surrender' }>,
  online: (id: string) => string | undefined,
  now: number,
) {
  const { gameId } = action;
  const target = action.type === 'surrender' ? actor : seats.find((s) => s.id === action.targetId);
  if (!target || target.bot_name !== null || !action.confirmed) throw new InvalidAction();
  const { clock, opening, players, bank } = state;
  const id = target.id;
  const reason = action.type === 'surrender' ? 'surrender' : action.reason;
  if (action.type === 'award-loss') {
    if (!actor.owner || target.owner || !state.waitingId) throw new InvalidAction();
    const absent = clock.offline[id];
    if (action.reason === 'absence') {
      if (online(id) || !absent || now < absent.eligibleAt) throw new InvalidAction();
    } else if (
      !online(id) ||
      absent ||
      clock.reason !== 'inactivity' ||
      clock.inactiveId !== id ||
      state.ready?.[id]?.[state.waitingId] === online(id)
    )
      throw new InvalidAction();
  }
  await checkpoint(client, gameId, state, seats, now);
  const assets = players[id]!;
  await client.query(
    `INSERT INTO game_results(game_id,participant_id,outcome,reason,assets,assets_returned)
 VALUES($1,$2,'loss',$3,$4,true)`,
    [gameId, id, reasons[reason], assets],
  );
  await client.query(
    'UPDATE game_participants SET eliminated_at=clock_timestamp() WHERE game_id=$1 AND id=$2',
    [gameId, id],
  );
  for (const [name, company] of Object.entries(bank)) {
    company.freeShares += assets.shares[name] ?? 0;
    if (company.freeShares) delete company.retryAuction;
    if (company.directorId === id) {
      company.directorId = null;
      company.index = null;
    }
  }
  // F09. Належність тендерів визначає список власника. Залишаємо активи тільки в історії.
  delete players[id];
  // F21. Вибуття іншого власника може збільшити ліміт. Запас уже нараховано.
  const offer = state.pending?.market;
  if (state.phase === 'offer' && offer?.kind === 'company') {
    offer.free = bank[offer.name]!.freeShares;
    offer.limit = Math.min(offer.free, offer.affordable);
  }
  if (state.shareDraw?.holders.some((h) => h.id === id)) {
    delete state.shareDraw;
    delete state.trade;
    state.phase = 'result';
  }
  delete clock.idle[id];
  delete clock.offline[id];
  if (clock.inactiveId === id) clock.inactiveId = null;
  if (state.ready) delete state.ready[id];
  const index = opening.order.indexOf(id);
  const cycle = [...opening.order.slice(index + 1), ...opening.order.slice(0, index)];
  opening.order.splice(index, 1);
  delete opening.rolls[id];
  if (opening.currentId === id) opening.currentId = opening.order[0]!;
  seats.splice(seats.indexOf(target), 1);
  const successor = cycle.map((pid) => seats.find((s) => s.id === pid)).find((s) => s?.profile_id);
  if (cycle.length === 1 || !successor) {
    if (cycle.length === 1) {
      await client.query(
        `INSERT INTO game_results(game_id,participant_id,outcome,reason,assets)
 VALUES($1,$2,'win','Єдиний учасник, що залишився',$3)`,
        [gameId, cycle[0], players[cycle[0]!]],
      );
    }
    state['finish'] =
      cycle.length === 1
        ? { winnerId: cycle[0]! }
        : { winnerId: null, reason: 'Завершено без переможця' };
    delete state.waitingId;
    delete state.ready;
    Reflect.deleteProperty(state, 'currentId');
    clearTurn(state);
    clock.since = null;
    await client.query(
      "UPDATE games SET status='finished',ended_at=clock_timestamp(),owner_id=NULL WHERE id=$1",
      [gameId],
    );
    return true;
  }
  if (target.owner) {
    await client.query('UPDATE games SET owner_id=$2 WHERE id=$1', [gameId, successor.profile_id]);
  }
  // F09 / F30. Не продаємо змінений пакет. Вкладений добір за
  // незмінного складу акціонерів триває, навіть якщо вибув спостерігач.
  if (state.roundSeries) {
    if (!state.shareDraw) finishSeries(state);
    else if (state.currentId === id) state.currentId = cycle[0]!;
  } else if (state.currentId === id) {
    const { trade, shareDraw } = state;
    nextTurn(state, cycle[0]!, false, index === 0);
    if (trade && shareDraw) {
      state.trade = trade;
      state.shareDraw = shareDraw;
      state.phase = trade.stage === 'draw' ? 'd20' : 'auction';
    }
  }
  return false;
}
