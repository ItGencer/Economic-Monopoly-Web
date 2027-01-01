import { randomInt } from 'node:crypto';
import { debit, money, type Player } from './accounting.mts';

export type ImagePurchase = { gain: number; priceCents: number };

export function blockedPurchase(player: Player, purchase: ImagePurchase) {
  if (player.image + purchase.gain > 20) return 'Межа іміджу +20';
  if (purchase.priceCents > player.balanceCents) return 'Бракує коштів';
  return null;
}

export function imageOffer(
  player: Player,
  type: 'image' | 'ad',
  draw = (limit: number) => randomInt(limit),
) {
  const purchases: ImagePurchase[] = [];
  if (type === 'image') {
    // E07.3. Два незалежні розіграші. Навіть за +20 показуємо картку з приростом +1.
    const limit = Math.max(1, Math.min(10, 20 - player.image));
    purchases.push({ gain: draw(limit) + 1, priceCents: (draw(20) + 1) * 50_000 });
  } else {
    const pool = [1, 2, 3, 4, 5];
    for (let i = 0; i < 3; i++) {
      const gain = pool.splice(draw(pool.length), 1)[0]!;
      purchases.push({ gain, priceCents: gain * 50_000 });
    }
    purchases.sort((a, b) => a.gain - b.gain);
  }
  const options = purchases.map((purchase) => {
    const reason = blockedPurchase(player, purchase);
    return {
      id: 'image-' + purchase.gain,
      label: 'Купити +' + purchase.gain + ' за ' + money(purchase.priceCents),
      enabled: !reason,
      purchase,
      effects: {},
      result: '',
      ...(reason && { reason }),
    };
  });
  const decline = {
    id: 'decline',
    label: 'Відмовитися',
    enabled: true,
    effects: {},
    result: 'Ви відмовилися. Баланс та імідж збережено.',
  };
  return {
    title:
      'Імідж ' +
      (player.image > 0 ? '+' : '') +
      player.image +
      ' · Баланс ' +
      money(player.balanceCents) +
      (type === 'ad' ? '. Можна обрати лише одну пропозицію.' : '.'),
    mandatory: true,
    options: [...options, decline],
  };
}

export function buyImage(player: Player, purchase: ImagePurchase) {
  if (blockedPurchase(player, purchase)) return null;
  const payment = debit(player, purchase.priceCents);
  player.image += purchase.gain;
  return 'Імідж +' + purchase.gain + '. Поточний імідж ' + player.image + '. ' + payment;
}
