import { cellRules, type CellType } from './cell-rules';

// Контрольний порядок з E07.6 і F13. Номери відлічуємо окремо на кожному колі.
const tracks: Record<'inner' | 'outer', readonly CellType[]> = {
  inner: [
    'start',
    'deal',
    'chance',
    'bank',
    'deal',
    'image',
    'deal',
    'rest',
    'deal',
    'pr',
    'deal',
    'chance',
    'casino',
    'deal',
    'image',
    'deal',
    'rest',
    'deal',
  ],
  outer: [
    'image',
    'tender',
    'chance',
    'bank',
    'company',
    'tax',
    'client',
    'director',
    'tender',
    'pr',
    'image',
    'company',
    'ad',
    'chance',
    'bank',
    'tender',
    'client',
    'director',
    'company',
    'rest',
    'image',
    'tender',
    'chance',
    'bank',
    'company',
    'ad',
    'client',
    'director',
    'tender',
    'pr',
    'image',
    'company',
    'tax',
    'chance',
    'bank',
    'tender',
    'client',
    'director',
    'company',
    'ad',
  ],
};

describe('Короткі правила клітинок', () => {
  it('кожен тип має назву, підказку та принаймні одну позицію', () => {
    expect(Object.keys(cellRules)).toHaveLength(14);
    for (const cell of Object.values(cellRules)) {
      expect(cell.name.trim()).not.toBe('');
      expect(cell.summary.trim()).not.toBe('');
      expect(cell.inner.length + cell.outer.length).toBeGreaterThan(0);
    }
  });

  for (const track of ['inner', 'outer'] as const) {
    it(`відповідає порядку F13 без пропусків і повторів номерів на колі ${track}`, () => {
      const positions = Object.entries(cellRules).flatMap(([type, cell]) =>
        cell[track].map((number) => ({ number, type })),
      );
      expect(positions.sort((a, b) => a.number - b.number)).toEqual(
        tracks[track].map((type, index) => ({ number: index + 1, type })),
      );
    });
  }
});
