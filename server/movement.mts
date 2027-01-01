import { randomInt } from 'node:crypto';
import { cells, markets, type CellType } from '../src/contracts/board.mts';
import type { Circle, Movement } from '../src/contracts/game-sync.ts';
import type { Session } from './session.mts';

function track(circle: Circle) {
  const result: CellType[] = [];
  for (const type of Object.keys(cells) as CellType[]) {
    for (const number of cells[type][circle]) result[number - 1] = type;
  }
  return result;
}
const tracks = { inner: track('inner'), outer: track('outer') };

// F11. Тільки ці кидки дають дубль. Відлік починаємо з наступної клітинки.
export function move(state: Session, die = () => randomInt(1, 7)): Movement {
  const player = state.players[state.currentId]!;
  const { circle, cell: from } = player;
  const track = tracks[circle];
  const dice = circle === 'inner' ? [die()] : [die(), die()];
  const steps = dice.reduce((sum, n) => sum + n, 0);
  const path = Array.from({ length: steps }, (_, i) => ((from + i) % track.length) + 1);
  const to = path[path.length - 1]!;
  const cellType = track[to - 1]!;
  player.cell = to;
  state.extraTurn = dice.length === 2 && dice[0] === dice[1];
  const lucky = state.extraTurn && cellType === 'rest';
  return { circle, from, dice, path, cellType, lucky };
}

// F11 / F22. Враховуємо й останню позицію. Обробник зупинки не додає її повторно.
export function collectTenders(state: Session, movement: Movement) {
  const player = state.players[state.currentId]!;
  if (movement.circle !== 'outer') return 0;
  let added = 0;
  for (const cell of movement.path) {
    const tender = markets[cell];
    if (!tender) continue;
    const [name, price, , code] = tender;
    if (code && (player.tenders.includes(name) || player.tenders.includes(code))) added += price;
  }
  player.stock += added;
  return added;
}

// F14. Миттєві наслідки зупинки. Кроки з вибором відкриває playTurn.
export function landing(state: Session, movement: Movement) {
  const player = state.players[state.currentId]!;
  const { cellType, lucky } = movement;
  switch (cellType) {
    case 'rest':
      player.skipTurn = !lucky;
      return lucky
        ? 'Фарт! Пропуск скасовано.'
        : 'Ви пропустите один наступний звичайний хід без продажу акцій і кидка.';
    case 'start':
      return 'Зупинка на Start не змінює показники.';
    case 'pr':
      player.image -= 1;
      return 'Імідж зменшився на 1. Поточний імідж — ' + player.image + '. Гроші не списано.';
  }
  return 'Рух завершено. Дію клітинки «' + cells[cellType].name + '» ще не підключено.';
}
