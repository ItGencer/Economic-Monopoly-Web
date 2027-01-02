import { TestBed } from '@angular/core/testing';
import type { GameSnapshot, RoomIntent } from '../../../contracts/game-sync';
import { Room } from './room';

function mount(participantId: string) {
  const fixture = TestBed.createComponent(Room);
  const root: HTMLElement = fixture.nativeElement;
  const game: GameSnapshot = {
    gameId: 'room',
    participantId,
    status: 'waiting',
    version: 1,
    savedAt: '2026-12-30T10:00:00Z',
    waiting: { id: 'w1', ready: false },
    opening: null,
    participants: [
      { id: 'a', name: 'Олена', bot: false, owner: true, online: true, ready: false },
      { id: 'b', name: 'Олена', bot: false, owner: false, online: true, ready: true },
      { id: 'c', name: 'Бот1', bot: true, owner: false, online: true, ready: false },
    ],
  };
  const actions: RoomIntent[] = [];
  fixture.componentInstance.action.subscribe((intent) => actions.push(intent));
  fixture.componentRef.setInput('game', game);
  fixture.componentRef.setInput('disabled', false);
  fixture.detectChanges();
  return { fixture, root, game, actions };
}

describe('F10. Скасування після старту', () => {
  for (const status of ['paused', 'active'] as const) {
    it(status + ' — потрібна згода творця', () => {
      for (const id of ['a', 'b']) {
        const { fixture, root, game, actions } = mount(id);
        fixture.componentRef.setInput('game', {
          ...game,
          status,
          waiting: status === 'active' ? null : game.waiting,
        });
        fixture.detectChanges();
        const dialog = root.querySelector<HTMLDialogElement>(
          'dialog[aria-labelledby="cancel-title"]',
        );
        if (id === 'b') {
          expect(dialog).toBeNull();
          continue;
        }
        expect(dialog).toBeTruthy();
        dialog!.showModal = () => (dialog!.open = true);
        dialog!.close = () => (dialog!.open = false);
        const trigger = dialog!.previousElementSibling as HTMLButtonElement;
        trigger.click();
        dialog!.querySelector<HTMLButtonElement>('[autofocus]')!.click();
        expect(actions).toEqual([]);
        trigger.click();
        dialog!.querySelector<HTMLButtonElement>('.link')!.click();
        expect(actions).toEqual([{ type: 'cancel-game', confirmed: true }]);
      }
    });
  }
});

describe('F25 / F26. Посади', () => {
  it('Показує штраф до згоди, індекс до кидка та окремі доданки фіналу', () => {
    const { game, fixture, root, actions } = mount('a');
    function show(director: unknown, finalScore?: unknown) {
      fixture.componentRef.setInput('game', {
        ...game,
        status: 'active',
        waiting: null,
        session: { currentId: 'a', remainingMs: 120000, runningSince: null },
        turn: {
          phase: finalScore ? 'result' : 'offer',
          director,
          finalScore,
          allowed: [
            {
              label: 'Спробувати',
              intent: { type: 'choose-option', stepId: 's', optionId: 'final' },
            },
          ],
        },
      });
      fixture.detectChanges();
      return root.querySelector('.turn')!.textContent.replace(/\s/g, '');
    }
    expect(show({ kind: 'confirm', company: 'Висота', image: 5 })).toContain('+5→−5');
    expect(show({ kind: 'roll', company: 'Висота', image: 5, index: 4 })).toContain(
      'Індекскартки×4',
    );
    const cards = [
      { company: 'Висота', index: 2 },
      { company: 'Кадр', index: 3 },
    ];
    const step = { kind: 'final', cards, winning: 0, maximum: 30, combinations: 36 };
    const zero = show(step);
    expect(zero).toContain('Шансперемоги—0%');
    expect(zero).toContain('гарантовановтратите');
    root.querySelector<HTMLButtonElement>('[data-turn-action]')!.click();
    expect(actions).toEqual([{ type: 'choose-option', stepId: 's', optionId: 'final' }]);
    expect(
      show({ ...step, cards: cards.map((c) => ({ ...c, index: 5 })), maximum: 60, winning: 3 }),
    ).toContain('8,33%');
    const result = show(undefined, {
      rolls: cards.map((c) => ({ ...c, die: 6 })),
      total: 30,
      won: false,
    });
    expect(result).toContain('6×2=12');
    expect(result).toContain('6×3=18');
  });
});

describe('F28. Ставки', () => {
  it('Дозволяє ставку поза власним ходом і зберігає її за чужої відповіді до тайм-ауту', () => {
    const { fixture, root, game, actions } = mount('b');
    const auction = {
      id: 'lot',
      eventId: 'event',
      company: 'Мандри',
      price: 30,
      holdings: { a: 1000, b: 1000 },
      order: ['a', 'b'],
      rolls: { a: [12], b: [5] },
      stage: 'closed',
      stepId: 'bid',
      remainingMs: 120000,
      waiting: ['a', 'b'],
      bids: {},
      passed: [],
    };
    function show(remainingMs: number, waiting: string[]) {
      fixture.componentRef.setInput('game', {
        ...game,
        status: 'active',
        waiting: null,
        session: { currentId: 'a', runningSince: null, remainingMs: null },
        turn: { phase: 'auction', allowed: [], auction: { ...auction, remainingMs, waiting } },
      });
      fixture.detectChanges();
    }
    show(120000, ['a', 'b']);
    // Під час відсутності доступного балансу пропонуємо тільки пас.
    expect(root.querySelector('emw-auction input')).toBeNull();
    const stats = {
      balanceCents: 500000,
      stock: 0,
      debtCents: 0,
      image: 0,
      successfulDeals: 0,
      shares: {},
      tenders: [],
      canSellShares: false,
      hasReachedOuter: true,
    };
    game.stats = stats;
    show(119000, ['a', 'b']);
    const field = root.querySelector<HTMLInputElement>('emw-auction input')!;
    const submit = root.querySelector<HTMLButtonElement>('emw-auction .button--accent')!;
    for (const text of ['599.99', '5000.01', '700.123', '1234,56']) {
      field.value = text;
      field.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      expect(submit.disabled).toBe(text !== '1234,56');
    }
    show(45000, ['b']);
    expect(field.value).toBe('1234,56');
    submit.click();
    expect(actions).toEqual([
      { type: 'auction', decision: 'bid', stepId: 'bid', amountCents: 123456 },
    ]);
    show(0, ['b']);
    expect(submit.disabled).toBe(true);
  });
});

describe('Кімната за F04 та F05', () => {
  it('F17. Лише вибране фото, текст, знак і підтвердження серверного кроку', () => {
    const { game, fixture, root, actions } = mount('a');
    const intent = { type: 'confirm-result', stepId: 'saved' };
    for (const positive of [true, false]) {
      const card = {
        photo: positive ? 1 : 20,
        title: positive ? 'Старий борг' : 'Кіностудія',
        category: positive ? 'positive' : 'negative',
        text: positive ? 'Повернули позику.' : 'Оплата зйомок.',
        amountCents: positive ? 50000 : -1000000,
        applied: true,
      };
      fixture.componentRef.setInput('game', {
        ...game,
        status: 'active',
        waiting: null,
        session: {
          currentId: 'a',
          remainingMs: 120000,
          runningSince: null,
          idleMs: 0,
          reason: null,
          inactiveId: null,
        },
        turn: {
          phase: 'result',
          bonus: false,
          card,
          result: 'Борг 0.',
          allowed: [{ label: 'Підтвердити ознайомлення', intent }],
        },
      });
      fixture.detectChanges();
      const photos = root.querySelectorAll<HTMLImageElement>('.turn img');
      expect(photos.length).toBe(1);
      expect(photos[0]!.getAttribute('src')).toBe('/chance/' + card.photo + '.webp');
      expect(photos[0]!.alt).toBe(card.title);
      const caption = root.querySelector('figcaption')!.textContent.replace(/\s/g, '');
      expect(caption).toBe(positive ? 'Повернулипозику.+500' : 'Оплатазйомок.−10000');
      expect(root.querySelector('.turn__event p')!.textContent).toBe('Борг 0.');
    }
    root.querySelector<HTMLButtonElement>('[data-turn-action]')!.click();
    expect(actions).toEqual([intent]);
  });

  it('F21 / F23. Ліміт, попередня ціна, зміна кроку та продаж усього запасу', () => {
    const { game, fixture, root, actions } = mount('a');
    const current = {
      ...game,
      status: 'active',
      waiting: null,
      session: {
        currentId: 'a',
        remainingMs: 120000,
        runningSince: null,
        idleMs: 0,
        reason: null,
        inactiveId: null,
      },
    };
    function show(stepId: string, optionId: string, market: unknown) {
      fixture.componentRef.setInput('game', {
        ...current,
        turn: {
          phase: 'offer',
          bonus: false,
          market,
          allowed: [{ label: 'Підтвердити', intent: { type: 'choose-option', stepId, optionId } }],
        },
      });
      fixture.detectChanges();
    }
    show('c1', 'buy-shares', {
      kind: 'company',
      name: 'Мандри',
      price: 30,
      held: 603,
      stockAdded: 1809,
      stock: 2349,
      free: 100,
      affordable: 140,
      limit: 100,
      balanceCents: 420000,
    });
    const field = root.querySelector<HTMLInputElement>('.turn input')!;
    const button = root.querySelector<HTMLButtonElement>('.turn [data-turn-action]')!;
    for (const q of ['0', '1.2', '101', '80']) {
      field.value = q;
      field.dispatchEvent(new Event('input'));
      fixture.detectChanges();
      expect(button.disabled).toBe(q !== '80');
    }
    expect(root.querySelector('.turn__risk')!.textContent.replace(/\s/g, '')).toContain('2400');
    button.click();
    show('c2', 'sell-stock', { kind: 'client', limit: 25000, index: 15, image: 20 });
    expect(root.querySelector<HTMLInputElement>('.turn input')!.value).toBe('');
    root.querySelector<HTMLButtonElement>('.turn__actions button')!.click();
    fixture.detectChanges();
    show('c2', 'sell-stock', { kind: 'client', limit: 25000, index: 15, image: 20 });
    expect(root.querySelector<HTMLInputElement>('.turn input')!.value).toBe('25000');
    root.querySelector<HTMLButtonElement>('.turn [data-turn-action]')!.click();
    expect(actions).toEqual([
      { type: 'choose-option', stepId: 'c1', optionId: 'buy-shares', quantity: 80 },
      { type: 'choose-option', stepId: 'c2', optionId: 'sell-stock', quantity: 25000 },
    ]);
  });
  it('F24. Розрахунок і ризик доступні виконавцю, після третьої спроби залишається сплата', () => {
    const { game, fixture, root, actions } = mount('a');
    const pay = { type: 'choose-option', stepId: 'tax', optionId: 'pay' } as const;
    const evade = { ...pay, optionId: 'evade' };
    const show = (participantId: string, used: number) => {
      const current: GameSnapshot = {
        ...game,
        status: 'active',
        waiting: null,
        participantId,
        session: {
          currentId: 'a',
          remainingMs: 120000,
          runningSince: null,
          idleMs: 0,
          reason: null,
          inactiveId: null,
        },
        turn: {
          phase: 'offer',
          bonus: false,
          tax: {
            balanceCents: 2000000,
            attemptsUsed: used,
            vatCents: 400000,
            militaryCents: 100000,
            socialCents: 40000,
            totalCents: 540000,
            afterPaymentCents: 1460000,
            ...(used === 1 && {
              risk: {
                attempt: 2,
                chance: 25,
                multiplier: 5,
                liabilityCents: 2700000,
                remainingCents: 0,
                shortageCents: 700000,
              },
            }),
          },
          allowed: [
            { label: 'Сплатити податки', intent: pay },
            ...(used === 1 ? [{ label: 'Ухилитися від сплати податків', intent: evade }] : []),
          ],
        },
      };
      fixture.componentRef.setInput('game', current);
      fixture.detectChanges();
      return root.querySelector<HTMLElement>('.turn')!;
    };
    expect(show('b', 1).textContent).not.toContain('ПДВ');
    const turn = show('a', 1);
    const warning = turn.textContent.replace(/\s+/g, ' ');
    for (const term of [
      'ПДВ',
      'Військовий збір',
      'ЄСВ',
      '5 400',
      '14 600',
      '1/3',
      '2/3',
      '25%',
      '27 000',
      '7 000',
      'Start',
    ])
      expect(warning).toContain(term);
    turn.querySelectorAll<HTMLButtonElement>('button')[1]!.click();
    expect(actions).toEqual([evade]);
    expect(show('a', 3).textContent).toContain('Ухилення недоступне');
    expect(turn.querySelectorAll('button').length).toBe(1);
  });
  it('F18. За +20 видно заблоковану картку та причину, доступна тільки відмова', () => {
    const { game, fixture, root, actions } = mount('a');
    const intent = { type: 'choose-option', stepId: 'img', optionId: 'decline' } as const;
    const current: GameSnapshot = {
      ...game,
      status: 'active',
      waiting: null,
      session: {
        currentId: 'a',
        remainingMs: 120000,
        runningSince: null,
        idleMs: 0,
        reason: null,
        inactiveId: null,
      },
      turn: {
        phase: 'offer',
        bonus: false,
        blocked: [{ label: 'Купити +1 за 500', reason: 'Межа іміджу +20' }],
        allowed: [{ label: 'Відмовитися', intent }],
      },
    };
    fixture.componentRef.setInput('game', current);
    fixture.detectChanges();
    const blocked = root.querySelector<HTMLButtonElement>('.turn button:disabled')!;
    expect(blocked.textContent).toContain('+1 за 500');
    expect(blocked.textContent).toContain('Межа іміджу +20');
    blocked.click();
    root.querySelector<HTMLButtonElement>('.turn button:enabled')!.click();
    expect(actions).toEqual([intent]);
    fixture.componentRef.setInput('game', { ...current, participantId: 'b' });
    fixture.detectChanges();
    expect(root.querySelector('.turn button')).toBeNull();
  });
  it('F15. Шанс і потрібна грань видимі лише виконавцю', () => {
    const { game, root, fixture } = mount('a');
    function terms(minimum: number, winningFaces: number, participantId = 'a') {
      fixture.componentRef.setInput('game', {
        ...game,
        status: 'active',
        waiting: null,
        participantId,
        session: {
          currentId: 'a',
          round: 1,
          remainingMs: 120000,
          runningSince: null,
          idleMs: 0,
          reason: null,
          inactiveId: null,
        },
        turn: {
          phase: 'offer',
          bonus: false,
          allowed: [],
          deal: { amountCents: 100000, index: 5, minimum, winningFaces },
        },
      });
      fixture.detectChanges();
      return Array.from(root.querySelectorAll('.turn__terms dd'), (el) =>
        el.textContent?.replace(/\s/g, ''),
      );
    }
    expect(terms(6, 1)).toEqual(['1000', '5', 'Від6', '16,67%']);
    expect(terms(-1, 6).slice(2)).toEqual(['Будь-якийкидок', '100%']);
    expect(terms(7, 0).slice(2)).toEqual(['Недосяжно', '0%']);
    expect(terms(6, 1, 'b')).toEqual([]);
  });
  it('F16. Ставка й парність надсилаються окремо, на паузі дій немає', () => {
    const { game, root, fixture, actions } = mount('a');
    const allowed = Array.from({ length: 20 }, (_, i) => ({
      label: String(100 * (i + 1)),
      intent: { type: 'set-stake' as const, stepId: 'bet', stake: 100 * (i + 1) },
    }));
    const even = { type: 'choose-option', stepId: 'bet', optionId: 'even' } as const;
    const active: GameSnapshot = {
      ...game,
      status: 'active',
      waiting: null,
      session: {
        currentId: 'a',
        round: 1,
        remainingMs: 120000,
        runningSince: null,
        idleMs: 0,
        reason: null,
        inactiveId: null,
      },
      turn: {
        phase: 'offer',
        bonus: false,
        casinoStake: 100,
        allowed: [...allowed, { label: 'Парне', intent: even }],
      },
    };
    fixture.componentRef.setInput('game', active);
    fixture.detectChanges();
    const select = root.querySelector<HTMLSelectElement>('.turn select')!;
    expect(select.options.length).toBe(20);
    expect(select.value).toBe('100');
    select.value = '500';
    select.dispatchEvent(new Event('change'));
    expect(actions).toEqual([allowed[4]!.intent]);
    fixture.componentRef.setInput('game', {
      ...active,
      turn: { ...active.turn, casinoStake: 500 },
    });
    fixture.detectChanges();
    expect(select.value).toBe('500');
    root.querySelector<HTMLButtonElement>('.turn button')!.click();
    expect(actions[1]).toEqual(even);
    fixture.componentRef.setInput('game', { ...active, status: 'paused' });
    fixture.detectChanges();
    expect(root.querySelector('.turn select')).toBeNull();
  });
  it('DEV-20. Кидок доступний виконавцю, обидва бачать рух і раунд', () => {
    const { root, game, actions, fixture } = mount('a');
    const intent = { type: 'roll', stepId: 'roll-2' } as const;
    const next: GameSnapshot = {
      ...game,
      status: 'active',
      waiting: null,
      session: {
        currentId: 'a',
        round: 2,
        remainingMs: 120000,
        runningSince: null,
        idleMs: 0,
        reason: null,
        inactiveId: null,
      },
      turn: {
        phase: 'before-roll',
        bonus: true,
        luckyBonus: true,
        allowed: [{ label: 'Кинути кубики · 2D6', intent }],
      },
    };
    const render = (value: GameSnapshot) => {
      fixture.componentRef.setInput('game', value);
      fixture.detectChanges();
      return root.querySelector<HTMLButtonElement>('[data-turn-action]');
    };
    expect(render({ ...next, participantId: 'b' })).toBeNull();
    expect(render({ ...next, session: { ...next.session!, remainingMs: 0 } })?.disabled).toBe(true);
    render(next)!.click();
    expect(root.querySelector('.turn__owner')?.textContent).toContain('Раунд 2');
    expect(root.querySelector('.turn__owner')?.textContent).toContain('Фарт');
    expect(actions).toEqual([intent]);
    const result: GameSnapshot = {
      ...next,
      turn: {
        phase: 'result',
        bonus: true,
        allowed: [],
        result: 'Результат ходу',
        movement: {
          circle: 'outer',
          from: 39,
          dice: [2, 3],
          path: [40, 1, 2, 3, 4],
          cellType: 'bank',
          lucky: false,
        },
      },
    };
    render(result);
    expect(root.querySelector('.turn__move')?.textContent).toContain('№04 Банк');
    expect(root.textContent).toContain('Результат ходу');
    expect(render({ ...result, participantId: 'b' })).toBeNull();
    expect(root.querySelectorAll('.turn__dice svg')).toHaveLength(2);
    expect(root.textContent).not.toContain('Результат ходу');
  });
  it('показує кнопку Ready лише у власному рядку і порожню клітинку бота', () => {
    const { root, fixture, actions } = mount('a');
    const rows = root.querySelectorAll('tbody tr');
    expect(rows.length).toBe(3);
    expect(root.querySelectorAll('.ready button').length).toBe(1);
    const button = rows[0]!.querySelector<HTMLButtonElement>('.ready button')!;
    button.click();
    expect(actions).toEqual([{ type: 'set-ready', ready: true }]);
    expect(rows[1]!.querySelector('.ready')!.textContent).toContain('✓ Ready');
    expect(rows[2]!.querySelector('.ready')!.textContent.trim()).toBe('');
    rows[1]!.querySelector<HTMLButtonElement>('.manage button')!.click();
    expect(actions[1]).toEqual({ type: 'remove', targetId: 'b' });
    fixture.componentRef.setInput('disabled', true);
    fixture.detectChanges();
    expect(button.disabled).toBe(true);
    expect(root.querySelector(':scope > .actions > button:enabled')).toBeNull();
    expect(root.querySelector<HTMLButtonElement>('dialog button[autofocus]')!.disabled).toBe(false);
  });
  it('гість може вийти, склад після старту закритий, місця відповідають кидкам', () => {
    const { root, game, fixture, actions } = mount('b');
    expect(root.querySelector('.manage')).toBeNull();
    root.querySelector<HTMLButtonElement>('.actions button')!.click();
    expect(actions).toEqual([{ type: 'leave' }]);
    fixture.componentRef.setInput('game', {
      ...game,
      status: 'active',
      waiting: null,
      opening: { order: ['c', 'a', 'b'], currentId: 'c', rolls: { a: [3, 5], b: [3, 1], c: [6] } },
    });
    fixture.detectChanges();
    expect(root.querySelector('.manage')).toBeNull();
    expect(root.querySelector(':scope > .actions > button')?.textContent).toContain('Здатися');
    expect(root.querySelector('tbody tr')!.textContent).toContain('Бот1');
    expect(root.querySelector('tbody tr')!.textContent).toContain('Перший хід');
    expect(root.textContent).toContain('3 → 5');
  });
  it('F08. Показує тривалість і наслідки, блокує підтвердження після повернення', () => {
    const { root, game, fixture, actions } = mount('a');
    const paused: GameSnapshot = {
      ...game,
      status: 'paused',
      session: {
        currentId: 'a',
        reason: 'disconnect',
        inactiveId: null,
        remainingMs: 50000,
        runningSince: null,
        idleMs: 70000,
      },
      participants: game.participants.map((row) =>
        row.id === 'b'
          ? {
              ...row,
              ready: false,
              online: false,
              absence: { since: Date.now() - 864010000, eligibleAt: Date.now() - 10000 },
              assets: ['Акції «Байт» × 50'],
            }
          : row,
      ),
    };
    fixture.componentRef.setInput('game', paused);
    fixture.detectChanges();
    const dialog = root.querySelector('dialog')!;
    dialog.showModal = () => (dialog.open = true);
    dialog.close = () => (dialog.open = false);
    root.querySelector<HTMLButtonElement>('.manage button')!.click();
    fixture.detectChanges();
    expect(dialog.open).toBe(true);
    expect(dialog.textContent).toContain('Акції «Байт» × 50');
    expect(dialog.textContent).toContain('240 год');
    fixture.componentRef.setInput('game', {
      ...paused,
      version: 2,
      participants: game.participants,
    });
    fixture.detectChanges();
    expect(dialog.querySelector<HTMLButtonElement>('.link')!.disabled).toBe(true);
    expect(actions).toEqual([]);
  });
  it('S02. Показує поточну пропозицію та підтвердження лише виконавцю в активній грі', () => {
    const { fixture, game, root, actions } = mount('a');
    const intent = { type: 'choose-option', stepId: 'offer-1', optionId: 'take' } as const;
    const current: GameSnapshot = {
      ...game,
      status: 'active',
      waiting: null,
      session: {
        currentId: 'a',
        remainingMs: 120000,
        runningSince: null,
        idleMs: 0,
        reason: null,
        inactiveId: null,
      },
      turn: {
        phase: 'offer',
        bonus: false,
        prompt: 'Оберіть дію',
        allowed: [{ label: 'Прийняти', intent }],
      },
    };
    const show = (next: GameSnapshot) => {
      fixture.componentRef.setInput('game', next);
      fixture.detectChanges();
      return root.querySelector<HTMLButtonElement>('[data-turn-action]');
    };
    expect(show({ ...current, participantId: 'b' })).toBeNull();
    expect(root.textContent).not.toContain('Оберіть дію');
    expect(show({ ...current, status: 'paused', waiting: game.waiting })).toBeNull();
    show(current)!.click();
    expect(actions).toEqual([intent]);
    const confirm = { type: 'confirm-result', stepId: 'result-1' } as const;
    const result: GameSnapshot = {
      ...current,
      turn: {
        phase: 'result',
        bonus: false,
        result: 'Запас поповнено',
        allowed: [{ label: 'Підтвердити ознайомлення', intent: confirm }],
      },
    };
    fixture.componentRef.setInput('disabled', true);
    expect(show(result)!.disabled).toBe(true);
    expect(root.textContent).toContain('Запас поповнено');
    fixture.componentRef.setInput('disabled', false);
    show(result)!.click();
    expect(actions).toEqual([intent, confirm]);
    expect(root.textContent).not.toContain('Завершити хід');
  });
});
