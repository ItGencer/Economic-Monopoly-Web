import { initialTurn } from './turn.mts';
import { newClock, type Session } from './session.mts';
import { companies } from './room.mts';

export function session(order = ['a', 'b']): Session {
  return {
    ...initialTurn(),
    round: 1,
    currentId: order[0]!,
    clock: newClock(1),
    opening: { order, currentId: order[0]!, rolls: {} },
    bank: Object.fromEntries(
      companies.map((name) => [name, { freeShares: 2000, directorId: null, index: null }]),
    ),
    players: Object.fromEntries(
      order.map((id) => [
        id,
        {
          balanceCents: 2_000_000,
          debtCents: 0,
          successfulDeals: 0,
          taxAttemptsUsed: 0,
          hasReachedOuter: false,
          stock: 0,
          image: 0,
          shares: {},
          positions: [],
          tenders: [],
          circle: 'inner' as const,
          cell: 1,
          skipTurn: false,
        },
      ]),
    ),
  };
}
