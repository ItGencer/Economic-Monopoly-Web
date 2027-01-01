import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { Board } from './board';
import { tracks } from './board-data';
import type { GameSnapshot, BoardStats } from '../../../../contracts/game-sync';

// Незалежний контроль F13 у порядку руху, включно з усіма назвами компаній і тендерів.
const reference = {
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
    'tender:Україна',
    'chance',
    'bank',
    'company:Мандри',
    'tax',
    'client',
    'director',
    'tender:США',
    'pr',
    'image',
    'company:Висота',
    'ad',
    'chance',
    'bank',
    'tender:Австралія',
    'client',
    'director',
    'company:Вольт',
    'rest',
    'image',
    'tender:Бразилія',
    'chance',
    'bank',
    'company:Пульс',
    'ad',
    'client',
    'director',
    'tender:Китай',
    'pr',
    'image',
    'company:Байт',
    'tax',
    'chance',
    'bank',
    'tender:ОАЕ',
    'client',
    'director',
    'company:Кадр',
    'ad',
  ],
} as const;
function mount() {
  const fixture = TestBed.createComponent(Board);
  const game: GameSnapshot = {
    gameId: 'id',
    participantId: 'a',
    version: 12,
    savedAt: '2026-12-31T12:00:00Z',
    status: 'active',
    waiting: null,
    opening: null,
    session: {
      currentId: 'a',
      reason: null,
      inactiveId: null,
      remainingMs: 70000,
      runningSince: 100,
      idleMs: 50000,
    },
    participants: ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({
      id,
      name: i ? 'Бот' + i : 'Олена',
      owner: i === 0,
      online: true,
      ready: false,
      bot: i > 0,
      position: { seat: i + 1, cell: 1, circle: 'inner' },
    })),
  };
  const stats: BoardStats = {
    shares: {},
    tenders: [],
    canSellShares: false,
    balanceCents: 2000000,
    debtCents: 0,
    image: 0,
    stock: 0,
    successfulDeals: 0,
    hasReachedOuter: false,
  };
  fixture.componentRef.setInput('game', game);
  fixture.componentRef.setInput('stats', stats);
  fixture.componentRef.setInput('remaining', 70);
  fixture.detectChanges();
  const root: HTMLElement = fixture.nativeElement;
  return { fixture, game, stats, root };
}

describe('E02 / F13. Поле', () => {
  afterEach(() => vi.restoreAllMocks());
  it('DEV-19. Показує окремі стартові показники, порожній запас і відсутність пакетів', () => {
    const { root } = mount();
    const values = Array.from(root.querySelectorAll('.stats > div strong'), (n) =>
      n.textContent?.replace(/\s/g, ''),
    );
    expect(values).toEqual(['20000', '0', '0', '0', '0/5']);
    const dialog = root.querySelector('dialog')!;
    expect(dialog.textContent).toContain('У вас поки немає акцій');
    expect(dialog.textContent).toContain('У вас поки немає тендерів');
    expect(dialog.textContent).toContain('Продаж клієнту недоступний');
    expect(dialog.querySelector('.button')).toBeNull();
  });
  it('E02 / F23. Розділяє запас і вартість тендерів, пояснює повернення після боргу', () => {
    const { root, stats, fixture } = mount();
    fixture.componentRef.setInput('stats', {
      ...stats,
      balanceCents: 0,
      debtCents: 55025,
      stock: 321,
      tenders: ['UA', 'США', 'AU', 'Бразилія', 'CN', 'ОАЕ'],
      hasReachedOuter: true,
      image: -4,
    });
    fixture.detectChanges();
    const dialog = root.querySelector('dialog')!;
    expect(Array.from(dialog.querySelectorAll('dd'), (n) => n.textContent)).toEqual([
      '0',
      '550,25',
      '-4',
      '321',
    ]);
    expect(dialog.querySelectorAll('li')).toHaveLength(6);
    expect(dialog.querySelector('.total strong')?.textContent?.replace(/\s/g, '')).toBe('2400');
    expect(dialog.textContent).toContain('автоматично повернетеся');
    expect(root.textContent).not.toContain('Успішні угоди');
    expect(dialog.textContent).not.toContain('Запас порожній');
  });
  it('F12. Розрахунок для одного пакета скидається після зміни права дії', () => {
    const { root, stats, game, fixture } = mount();
    const mine: GameSnapshot = {
      ...game,
      turn: { phase: 'before-roll', bonus: false, allowed: [] },
    };
    const assets = {
      ...stats,
      shares: { Мандри: 1000, Вольт: 1020, Байт: 1, Кадр: 0 },
      canSellShares: true,
    };
    fixture.componentRef.setInput('stats', assets);
    const render = (next: GameSnapshot) => {
      fixture.componentRef.setInput('game', next);
      fixture.detectChanges();
      return root.querySelector<HTMLButtonElement>('dialog .button');
    };
    expect(render({ ...mine, participantId: 'b' })).toBeNull();
    expect(root.querySelector('dialog')?.textContent).toContain('Спостерігаєте');
    expect(render({ ...mine, status: 'paused' })).toBeNull();
    render(mine)!.click();
    fixture.detectChanges();
    const inputs = root.querySelectorAll<HTMLInputElement>('dialog input');
    expect(inputs).toHaveLength(3);
    expect(Array.from(root.querySelectorAll('tbody tr th'), (n) => n.textContent)).toEqual([
      'Мандри',
      'Вольт',
      'Байт',
    ]);
    expect(root.textContent).toContain('51%');
    expect(root.textContent).toContain('0,05%');
    const enter = (index: number, value: string) => {
      inputs[index]!.value = value;
      inputs[index]!.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      return root.querySelectorAll('output')[index]?.textContent?.replace(/\s/g, '');
    };
    expect(enter(0, '1000')).toBe('Виплата24000');
    fixture.componentRef.setInput('stats', structuredClone(assets));
    render({ ...mine, version: mine.version + 1 });
    expect(root.querySelector<HTMLInputElement>('dialog input')?.value).toBe('1000');
    expect(enter(1, '1020')).toBe('Виплата32640');
    expect(inputs[0]!.value).toBe('');
    for (const invalid of ['1.5', '0', '2', '-1'])
      expect(enter(2, invalid)).toBe('Перевіртекількість');
    expect(enter(2, '1')).toBe('Виплата40');
    expect(render({ ...mine, turn: { phase: 'movement', bonus: false, allowed: [] } })).toBeNull();
    expect(render(mine)).not.toBeNull();
    expect(root.querySelector('dialog input')).toBeNull();
    fixture.componentRef.setInput('disabled', true);
    expect(render(mine)).toBeNull();
    expect(assets.shares.Мандри).toBe(1000);
  });
  it('F12. Перед викупом видно втрату посади, борг і надлишок. Лише підтвердження надсилає продаж', () => {
    const { fixture, root, stats, game } = mount();
    fixture.componentRef.setInput('game', {
      ...game,
      turn: {
        phase: 'before-roll',
        bonus: false,
        allowed: [{ label: 'Кинути', intent: { type: 'roll', stepId: 'r1' } }],
      },
    });
    fixture.componentRef.setInput('stats', {
      ...stats,
      canSellShares: true,
      shares: { Вольт: 1020 },
      directorships: ['Вольт'],
      debtCents: 3000,
    });
    const emit = vi.fn();
    fixture.componentInstance.sale.subscribe(emit);
    fixture.detectChanges();
    const click = (selector: string) => {
      root.querySelector<HTMLButtonElement>(selector)!.click();
      fixture.detectChanges();
    };
    click('dialog .button');
    const input = root.querySelector<HTMLInputElement>('dialog input')!;
    input.value = '1';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    click('.estimate button');
    const message = root.querySelector('.confirm')!.textContent;
    expect(message).toContain('Погашення 30');
    expect(message).toContain('На баланс 2');
    expect(message).toContain('втратите посаду');
    click('.confirm button:last-child');
    expect(emit).not.toHaveBeenCalled();
    click('.estimate button');
    click('.confirm button:first-of-type');
    expect(emit).toHaveBeenCalledWith({
      type: 'sell-shares',
      company: 'Вольт',
      stepId: 'r1',
      quantity: 1,
    });
  });
  it('відтворює 58 позицій, 24 кадри й обидва периметри без повторення координат', () => {
    const frames = new Set<string>();
    for (const circle of ['inner', 'outer'] as const) {
      const ring = tracks[circle];
      expect(ring.map((c) => c.type + (c.market ? ':' + c.name : ''))).toEqual(reference[circle]);
      const cols = circle === 'inner' ? 6 : 13,
        rows = circle === 'inner' ? 5 : 9;
      expect(new Set(ring.map((c) => c.x + ':' + c.y)).size).toBe(ring.length);
      for (const [i, c] of ring.entries()) {
        expect(c.number).toBe(i + 1);
        expect(c.label).toBe(String(i + 1).padStart(2, '0'));
        expect(c.rule.length).toBeGreaterThan(10);
        expect(c.x === 1 || c.x === cols || c.y === 1 || c.y === rows).toBe(true);
        const next = ring[(i + 1) % ring.length]!;
        expect(Math.abs(c.x - next.x) + Math.abs(c.y - next.y)).toBe(1);
        frames.add((c.market ? 'market' : 'actions') + c.frame);
      }
    }
    expect(frames.size).toBe(24);
    expect(tracks.outer.filter((c) => c.type === 'company').map((c) => c.price)).toEqual(
      [30, 50, 40, 30, 50, 40].map((n) => 'Акція — ' + n + ' · Товар — ' + n / 10),
    );
    expect(tracks.outer.filter((c) => c.type === 'tender').map((c) => c.price)).toEqual(
      [200, 550, 400, 300, 500, 450].map((n) => 'Ціна тендера — ' + n),
    );
  });
  it('зберігає картку й коло при resize без зміни фішок, таймера або версії', () => {
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(0);
    const { root, fixture, game } = mount();
    const before = structuredClone(game);
    expect(root.querySelectorAll('.cell').length).toBe(58);
    expect(root.querySelectorAll('#board-inner .pieces .pawn').length).toBe(6);
    root.querySelectorAll<HTMLButtonElement>('.routes button')[1]!.click();
    fixture.detectChanges();
    const cell = root.querySelectorAll<HTMLButtonElement>('#board-outer .cell')[11]!;
    cell.click();
    fixture.detectChanges();
    window.dispatchEvent(new Event('resize'));
    fixture.detectChanges();
    expect(root.querySelector('.board')?.getAttribute('data-circle')).toBe('outer');
    expect(cell.getAttribute('aria-pressed')).toBe('true');
    expect(root.querySelector('.detail')?.textContent).toContain('Висота');
    expect(root.querySelector('.detail')?.textContent).toContain('Акція — 50');
    expect(game).toEqual(before);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    fixture.detectChanges();
    expect(root.querySelector('.detail')).toBeNull();
    expect(document.activeElement).toBe(cell);
  });
  it('S04. Використовує окремо коло й номер кожного учасника із сервера', () => {
    const { root, fixture, game } = mount();
    const participants = game.participants.map((p) =>
      p.id === 'a' ? { ...p, position: { seat: 1, circle: 'outer' as const, cell: 1 } } : p,
    );
    fixture.componentRef.setInput('game', { ...game, participants });
    fixture.detectChanges();
    expect(root.querySelector('.board')?.getAttribute('data-circle')).toBe('outer');
    expect(root.querySelectorAll('#board-inner .pieces .pawn').length).toBe(5);
    expect(root.querySelector('#board-outer .cell:first-child .mine')?.textContent).toContain('О');
    expect(
      root.querySelector('#board-outer .cell:first-child')?.getAttribute('aria-label'),
    ).toContain('Олена (ви)');
  });
});
