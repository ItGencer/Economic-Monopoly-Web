// E07.6 / F13. Єдина нумерація для серверного руху, поля та довідки.
export const cells = {
  start: { name: 'Start', inner: [1], outer: [] },
  deal: { name: 'Угода', inner: [2, 5, 7, 9, 11, 14, 16, 18], outer: [] },
  chance: { name: 'Випадковість', inner: [3, 12], outer: [3, 14, 23, 34] },
  bank: { name: 'Банк', inner: [4], outer: [4, 15, 24, 35] },
  image: { name: 'Імідж', inner: [6, 15], outer: [1, 11, 21, 31] },
  rest: { name: 'Відпочинок', inner: [8, 17], outer: [20] },
  pr: { name: 'Чорний піар', inner: [10], outer: [10, 30] },
  casino: { name: 'Казино', inner: [13], outer: [] },
  tender: { name: 'Тендер', inner: [], outer: [2, 9, 16, 22, 29, 36] },
  company: { name: 'Компанія', inner: [], outer: [5, 12, 19, 25, 32, 39] },
  tax: { name: 'Податкова', inner: [], outer: [6, 33] },
  client: { name: 'Клієнт', inner: [], outer: [7, 17, 27, 37] },
  director: { name: 'Директор', inner: [], outer: [8, 18, 28, 38] },
  ad: { name: 'Реклама', inner: [], outer: [13, 26, 40] },
} as const;
export type CellType = keyof typeof cells;

export const markets: Record<number, [string, number, number, string?]> = {
  5: ['Мандри', 30, 0],
  12: ['Висота', 50, 1],
  19: ['Вольт', 40, 2],
  25: ['Пульс', 30, 3],
  32: ['Байт', 50, 4],
  39: ['Кадр', 40, 5],
  2: ['Україна', 200, 6, 'UA'],
  9: ['США', 550, 7, 'US'],
  16: ['Австралія', 400, 8, 'AU'],
  22: ['Бразилія', 300, 9, 'BR'],
  29: ['Китай', 500, 10, 'CN'],
  36: ['ОАЕ', 450, 11, 'AE'],
};
