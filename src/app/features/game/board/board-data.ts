import { markets } from '../../../../contracts/board.mts';
import type { Circle } from '../../../../contracts/game-sync';
import { cellRules, type CellType } from '../../../shared/cell-rules';

// E02 / F13. Порядок кадрів на двох затверджених аркушах 3 × 4.
const actions: Record<Exclude<CellType, 'company' | 'tender'>, [number, string, string]> = {
  image: [0, '#80500a', '#a46207'],
  bank: [1, '#135b49', '#033b2b'],
  chance: [2, '#663976', '#b992b8'],
  client: [3, '#315c35', '#29473b'],
  director: [4, '#374a72', '#002a2c'],
  tax: [5, '#9d3626', '#efa178'],
  ad: [6, '#954414', '#f78a3a'],
  pr: [7, '#35364b', '#470616'],
  deal: [8, '#765427', '#173529'],
  casino: [9, '#8f2546', '#9d0915'],
  rest: [10, '#205e6a', '#73b7b4'],
  start: [11, '#513408', '#103d34'],
};
// E02 / F12. Для підказок і панелі використовуємо ті самі ціни.
export const listings = Object.values(markets).map(([name, price, , code]) => ({
  name,
  price,
  code,
}));
export const circles = { inner: 'Внутрішнє коло', outer: 'Зовнішнє коло' };

function tile(type: CellType, number: number) {
  if (type === 'company' || type === 'tender') {
    const [name, price, frame] = markets[number]!;
    return {
      name,
      frame,
      market: true,
      edge: '',
      color: type === 'company' ? '#1e4970' : '#105745',
      price:
        type === 'company'
          ? 'Акція — ' + price + ' · Товар — ' + price / 10
          : 'Ціна тендера — ' + price,
    };
  }
  const [frame, color, edge] = actions[type];
  return { name: cellRules[type].name, frame, color, edge, market: false, price: '' };
}

// F13. Координати потрібні лише для широкого поля. У DOM завжди зберігаємо порядок руху.
function ring(circle: Circle, columns: number, rows: number) {
  const points: { x: number; y: number }[] = [];
  for (let x = 1; x <= columns; x++) points.push({ x, y: 1 });
  for (let y = 2; y < rows; y++) points.push({ x: columns, y });
  for (let x = columns; x >= 1; x--) points.push({ x, y: rows });
  for (let y = rows - 1; y > 1; y--) points.push({ x: 1, y });
  const types: CellType[] = [];
  for (const type of Object.keys(cellRules) as CellType[]) {
    for (const number of cellRules[type][circle]) types[number - 1] = type;
  }
  return points.map(({ x, y }, index) => {
    const type = types[index]!;
    const number = index + 1;
    const label = String(number).padStart(2, '0');
    const photo = tile(type, number);
    const meta =
      circles[circle] + ' · №' + label + (photo.market ? ' · ' + cellRules[type].name : '');
    return { circle, x, y, type, number, label, meta, rule: cellRules[type].summary, ...photo };
  });
}
export const tracks = { inner: ring('inner', 6, 5), outer: ring('outer', 13, 9) };
export type BoardCell = (typeof tracks.inner)[number];
