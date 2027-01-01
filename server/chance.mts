import { randomInt } from 'node:crypto';
import type { ChanceCard } from '../src/contracts/game-sync.ts';
import { credit, debit } from './accounting.mts';
import { stories } from './chance-stories.mts';
import type { Session } from './session.mts';

const photos = stories.map((_, index) => index + 1);
export type ChanceDeck = { remaining: number[]; lastPhoto: number | null };

export function newDeck(): ChanceDeck {
  return { remaining: [...photos], lastPhoto: null };
}

// E05 / F17. Колода належить партії. Після 20-го фото попереднє тимчасово
// виключаємо тільки з першого вибору, але залишаємо в новій серії.
export function drawChance(state: Session, draw = (limit: number) => randomInt(limit)) {
  const deck = (state.chanceDeck ??= newDeck());
  if (!deck.remaining.length) deck.remaining = [...photos];
  const eligible = deck.remaining.filter((photo) => photo !== deck.lastPhoto);
  const photo = eligible[draw(eligible.length)]!;
  deck.remaining = deck.remaining.filter((id) => id !== photo);
  deck.lastPhoto = photo;

  // E07.5. Повторення знаків та сум дозволені навіть на межі двох серій.
  const category = draw(2) === 0 ? 'positive' : 'negative';
  const amount = (1 + draw(20)) * 50_000;
  const story = stories[photo - 1]!;
  const player = state.players[state.currentId]!;
  const message =
    category === 'positive' ? credit(player, amount) : debit(player, amount, 'chance');
  const card: ChanceCard = {
    photo,
    title: story.title,
    text: story[category],
    category,
    amountCents: category === 'positive' ? amount : -amount,
    applied: true,
  };
  return { card, message };
}
