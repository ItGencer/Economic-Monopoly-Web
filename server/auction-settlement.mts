import type { AuctionLot, AuctionResult } from '../src/contracts/game-sync.ts';
import { portionCents } from './accounting.mts';
import type { Session } from './session.mts';
import { InvalidAction } from './turn.mts';

// E07.4 / F29. Ваги вже у порядку D20. Цілі остачі не втрачають
// точності навіть тоді, коли добуток ставки на пакет більший за MAX_SAFE_INTEGER.
function distribute(total: number, weights: number[]) {
  const sum = BigInt(weights.reduce((a, b) => a + b, 0));
  const products = weights.map((w) => BigInt(total) * BigInt(w));
  const parts = products.map((n) => Number(n / sum));
  const order = products
    .map((n, i) => ({ i, rest: Number(n % sum) }))
    .sort((a, b) => b.rest - a.rest || a.i - b.i);
  const left = total - parts.reduce((a, b) => a + b, 0);
  for (const { i } of order.slice(0, left)) parts[i]!++;
  return parts;
}

export function quantityFor(lot: AuctionLot, id: string) {
  return lot.quantity ?? 1020 - lot.holdings[id]!;
}

export function verifyHoldings(s: Session, lot: AuctionLot) {
  if (!lot.order.every((id) => s.players[id])) throw new InvalidAction();
  if (!lot.company) return;
  const bank = s.bank[lot.company];
  let total = 0;
  for (const [id, p] of Object.entries(s.players)) {
    const n = p.shares[lot.company] ?? 0;
    if (n !== (lot.holdings[id] ?? 0) || !Number.isSafeInteger(n) || n < 0)
      throw new InvalidAction();
    total += n;
  }
  if (!bank || total + bank.freeShares !== 2000 || (!lot.seller && total !== 2000))
    throw new InvalidAction();
}

export function settle(s: Session, result: AuctionResult) {
  verifyHoldings(s, result);
  const { company, winner, seller, order, bids, holdings } = result;
  const bank = s.bank[company]!;
  if (!winner) {
    if (!seller) bank.retryAuction = true;
    return;
  }
  const buyer = s.players[winner]!;
  const price = bids[winner]!;
  const quantity = quantityFor(result, winner);
  if (
    !buyer ||
    !order.includes(winner) ||
    seller === winner ||
    !Number.isSafeInteger(price) ||
    price < quantity * result.price * 100 ||
    price > buyer.balanceCents
  )
    throw new InvalidAction();
  const sellers = seller ? [seller] : order.filter((id) => id !== winner);
  const sold = distribute(
    quantity,
    sellers.map((id) => holdings[id]!),
  );
  const compensation = portionCents(price, 3, 4);
  const payments = distribute(compensation, sold);
  result.compensationCents = compensation;
  result.bankCents = price - compensation;
  result.quantity = quantity;
  result.transfers = sellers.map((id, i) => {
    const left = holdings[id]! - sold[i]!;
    if (left < 0 || !Number.isSafeInteger(s.players[id]!.balanceCents + payments[i]!))
      throw new InvalidAction();
    return {
      id,
      quantity: sold[i]!,
      paidCents: payments[i]!,
      lostOffice: bank.directorId === id && left < 1020,
    };
  });
  // F29. Компенсація йде саме на баланс. Лише виграшна ставка списується.
  buyer.balanceCents -= price;
  buyer.shares[company] = (buyer.shares[company] ?? 0) + quantity;
  for (const transfer of result.transfers) {
    const p = s.players[transfer.id]!;
    p.shares[company] = holdings[transfer.id]! - transfer.quantity;
    p.balanceCents += transfer.paidCents;
    if (transfer.lostOffice) {
      bank.directorId = null;
      bank.index = null;
      p.positions = p.positions.filter((name) => name !== company);
    }
  }
  delete bank.retryAuction;
}
