import { randomInt, randomUUID } from 'node:crypto';
import { markets } from '../src/contracts/board.mts';
import type { MarketOffer, ShareDraw } from '../src/contracts/game-sync.ts';
import { credit, debit, money, type Player } from './accounting.mts';
import type { Session } from './session.mts';

export const prices = new Map(
  Object.values(markets)
    .filter((row) => !row[3])
    .map(([name, price]) => [name, price]),
);
const validQuantity = (n: number | undefined, limit: number): n is number =>
  n !== undefined && Number.isSafeInteger(n) && n >= 1 && n <= limit;
const stockText = (stock: number) => stock.toLocaleString('uk-UA');

function holders(s: Session, name: string) {
  return Object.entries(s.players)
    .map(([id, p]) => ({ id, count: p.shares[name] ?? 0 }))
    .filter((h) => h.count > 0);
}
function available(s: Session, name: string) {
  return 2000 - holders(s, name).reduce((sum, h) => sum + h.count, 0);
}

// F21 / F27. За першого вичерпання акцій кошти до D20 не перевіряємо.
// Після загального пасу повтор можливий лише за наявності хоча б одного покупця.
export function shareDraw(s: Session, company: string): ShareDraw | undefined {
  const bank = s.bank[company]!;
  const owners = holders(s, company);
  if (bank.freeShares || owners.some((h) => h.count >= 1020)) {
    delete bank.retryAuction;
    return;
  }
  const repeat = !!bank.retryAuction;
  if (
    repeat &&
    !owners.some(
      (h) => s.players[h.id]!.balanceCents >= (1020 - h.count) * prices.get(company)! * 100,
    )
  )
    return;
  return { id: randomUUID(), company, holders: owners, repeat };
}

export function companyStop(s: Session) {
  const p = s.players[s.currentId]!;
  const [name, price] = markets[p.cell]!;
  const held = p.shares[name] ?? 0;
  // F21. Нові акції дадуть товар лише за наступної зупинки.
  const stockAdded = held * (price / 10);
  p.stock += stockAdded;
  const affordable = Math.floor(p.balanceCents / (price * 100));
  const free = available(s, name);
  return {
    kind: 'company',
    name,
    price,
    held,
    free,
    affordable,
    limit: Math.min(affordable, free),
    stockAdded,
    stock: p.stock,
    balanceCents: p.balanceCents,
  } as const;
}

export function buyShares(
  s: Session,
  offer: Extract<MarketOffer, { kind: 'company' }>,
  quantity?: number,
) {
  const p = s.players[s.currentId]!;
  const { name, price } = offer;
  const bank = s.bank[name];
  if (
    !bank ||
    !validQuantity(quantity, offer.limit) ||
    prices.get(name) !== price ||
    markets[p.cell]?.[0] !== name ||
    (p.shares[name] ?? 0) !== offer.held ||
    bank.freeShares !== available(s, name) ||
    quantity > bank.freeShares ||
    quantity * price * 100 > p.balanceCents
  )
    return null;
  p.balanceCents -= quantity * price * 100;
  bank.freeShares -= quantity;
  p.shares[name] = offer.held + quantity;
  return (
    '«' +
    name +
    '». Придбано ' +
    quantity +
    ' акцій за ' +
    money(quantity * price * 100) +
    '. Ваш пакет ' +
    p.shares[name] +
    ' (' +
    (p.shares[name] / 20).toLocaleString('uk-UA') +
    '%). У банку ' +
    bank.freeShares +
    '. Баланс ' +
    money(p.balanceCents) +
    '.'
  );
}

// F12. Та сама сума у сотих для оцінки продажу та виплати банку.
export const buybackCents = (price: number) => price * 80;

export function sellShares(s: Session, name: string, quantity: number) {
  const p = s.players[s.currentId]!,
    bank = s.bank[name],
    price = prices.get(name);
  const count = p.shares[name] ?? 0;
  if (!bank || !price || !validQuantity(quantity, count) || bank.freeShares !== available(s, name))
    return null;
  const left = count - quantity;
  p.shares[name] = left;
  bank.freeShares += quantity;
  delete bank.retryAuction;
  let message = '«' + name + '». Продано ' + quantity + ' акцій. Залишилося ' + left + '. ';
  if (left < 1020 && bank.directorId === s.currentId) {
    bank.directorId = null;
    bank.index = null;
    p.positions = p.positions.filter((position) => position !== name);
    message += 'Посаду директора втрачено. ';
  }
  return message + credit(p, quantity * buybackCents(price));
}

export function tenderOwner(s: Session, name: string, code: string) {
  return Object.keys(s.players).find((id) => {
    const owned = s.players[id]!.tenders;
    return owned.includes(name) || owned.includes(code);
  });
}
export function buyTender(s: Session, offer: Extract<MarketOffer, { kind: 'tender' }>) {
  const p = s.players[s.currentId]!;
  const [name, price, , code] = markets[p.cell]!;
  if (
    !code ||
    name !== offer.name ||
    price !== offer.price ||
    price * 100 > p.balanceCents ||
    tenderOwner(s, name, code)
  )
    return null;
  p.balanceCents -= price * 100;
  p.tenders.push(name);
  return (
    'Ви придбали тендер «' +
    name +
    '» за ' +
    price +
    '. Баланс ' +
    money(p.balanceCents) +
    '. Запас зросте з наступного проходу.'
  );
}

// F22. Власник отримує повну ціну навіть тоді, коли частина платежу стала боргом.
export function payTender(s: Session, owner: string, name: string, price: number) {
  const receipt = credit(s.players[owner]!, price * 100);
  s.tenderPayment = { owner, receipt: 'Тендер «' + name + '». ' + receipt };
  return (
    'Тендер «' +
    name +
    '». Власнику нараховано ' +
    price +
    '. ' +
    debit(s.players[s.currentId]!, price * 100)
  );
}

export function clientStop(p: Player, draw = () => randomInt(5, 21)) {
  return { kind: 'client', index: draw(), image: p.image, limit: p.stock } as const;
}
export function startClientSale(
  p: Player,
  offer: Extract<MarketOffer, { kind: 'client' }>,
  quantity?: number,
  draw = () => randomInt(1, 21),
) {
  if (!validQuantity(quantity, offer.limit) || quantity > p.stock || p.image !== offer.image)
    return null;
  return { ...offer, quantity, playerDie: draw() };
}
export type ClientRoll = NonNullable<ReturnType<typeof startClientSale>>;

// F23. Ціна одиниці запасу дорівнює 100 сотим. Використовуємо тільки цілі числа.
export function settleClient(p: Player, roll: ClientRoll, draw = () => randomInt(1, 21)) {
  const { playerDie, quantity, image, index } = roll;
  const bankDie = draw();
  const delta = playerDie + image - bankDie - index;
  const percent = delta < 0 ? delta % 100 || 0 : delta;
  const revenueCents = quantity * (100 + percent);
  const differenceCents = quantity * percent;
  if (
    quantity > p.stock ||
    !Number.isSafeInteger(revenueCents) ||
    !Number.isSafeInteger(p.balanceCents + revenueCents)
  )
    throw new RangeError('Некоректний обсяг продажу');
  p.balanceCents += revenueCents;
  p.stock -= quantity;
  const message =
    'Продано ' +
    stockText(quantity) +
    '. Ваш D20 ' +
    playerDie +
    ' + імідж (' +
    image +
    ') = ' +
    (playerDie + image) +
    '. Банк ' +
    bankDie +
    ' + індекс ' +
    index +
    ' = ' +
    (bankDie + index) +
    '. Зміна ціни ' +
    delta +
    '%, застосовано ' +
    percent +
    '%. Різниця ' +
    money(differenceCents) +
    '. Виручка ' +
    money(revenueCents) +
    '. Баланс ' +
    money(p.balanceCents) +
    '. Запас ' +
    stockText(p.stock) +
    '.';
  return {
    message,
    clientResult: {
      ...roll,
      bankDie,
      delta,
      percent,
      revenueCents,
      differenceCents,
      stock: p.stock,
      balanceCents: p.balanceCents,
    },
  };
}
