import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ProfilePage } from './profile-page';

describe('Особисті дані за E05 та E06', () => {
  const url = '/api/profile';
  const guest = { id: '12345678-1234-1234-1234-123456789abc', nickname: 'Олена' };
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
  });
  afterEach(() => {
    TestBed.inject(HttpTestingController).verify();
    localStorage.removeItem('emw.nickname');
  });

  function mount() {
    const http = TestBed.inject(HttpTestingController);
    const fixture = TestBed.createComponent(ProfilePage);
    const root: HTMLElement = fixture.nativeElement;
    const input = () => root.querySelector('input')!;
    function submit(name: string) {
      input().value = name;
      input().dispatchEvent(new Event('input', { bubbles: true }));
      root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
      fixture.detectChanges();
    }
    fixture.detectChanges();
    const load = http.expectOne({ url, method: 'GET' });
    return { http, fixture, root, input, submit, load };
  }

  it('після створення підтверджує cookie перед показом профілю та зберігає лише ім’я', () => {
    const { http, fixture, root, input, submit, load } = mount();
    load.flush(null);
    fixture.detectChanges();
    submit('   ');
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input());
    http.expectNone(url);
    submit(' Олена ');
    const create = http.expectOne({ url, method: 'POST' });
    expect(create.request.body).toEqual({ nickname: 'Олена' });
    expect(root.querySelector('button:disabled')).toBeTruthy();
    create.flush(guest);
    expect(localStorage.getItem('emw.nickname')).toBeNull();
    http.expectOne({ url, method: 'GET' }).flush(guest);
    fixture.detectChanges();
    expect(root.querySelector('h2')?.textContent).toBe('Олена');
    http.expectOne('/api/profile/games').flush({
      games: [
        {
          id: '1',
          code: '008251',
          session: '008251-olena',
          created: true,
          status: 'waiting',
          activeMs: 0,
          humans: 1,
          bots: 0,
          outcome: null,
        },
      ],
      stats: { win: 0, loss: 0, cancelled: 0, total: 0, winRate: null },
    });
    fixture.detectChanges();
    expect(root.querySelector('a[href="/games/008251-olena"]')).toBeTruthy();
    expect(localStorage.getItem('emw.nickname')).toBe('Олена');
  });

  it('дозволяє скасувати редагування та повторити збереження після збою', () => {
    const { http, fixture, root, input, submit, load } = mount();
    load.flush(guest);
    fixture.detectChanges();
    http
      .expectOne('/api/profile/games')
      .flush({ games: [], stats: { win: 0, loss: 0, cancelled: 0, total: 0, winRate: null } });
    function edit() {
      root.querySelector('button')!.click();
      fixture.detectChanges();
      expect(input().value).toBe('Олена');
    }
    edit();
    root.querySelector<HTMLButtonElement>('button[type="button"]')!.click();
    fixture.detectChanges();
    http.expectNone(url);
    edit();
    submit('Ніка');
    http
      .expectOne({ url, method: 'PATCH' })
      .flush(null, { status: 503, statusText: 'Unavailable' });
    fixture.detectChanges();
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Спробуйте');
    expect(input().value).toBe('Ніка');
    expect(localStorage.getItem('emw.nickname')).toBe('Олена');
    submit('Ніка');
    const rename = http.expectOne({ url, method: 'PATCH' });
    expect(rename.request.body).toEqual({ nickname: 'Ніка' });
    rename.flush({ ...guest, nickname: 'Ніка' });
    fixture.detectChanges();
    expect(root.querySelector('h2')?.textContent).toBe('Ніка');
    expect(localStorage.getItem('emw.nickname')).toBe('Ніка');
  });

  it('E06. Розділяє створені й приєднані, не пропонує продовжити завершену гру', () => {
    const { http, fixture, root, load } = mount();
    load.flush(guest);
    fixture.detectChanges();
    const common = { createdAt: '2027-01-02T00:00:00Z', activeMs: 3_661_000, humans: 2, bots: 1 };
    localStorage.setItem('emw.game.done', 'old');
    http.expectOne('/api/profile/games').flush({
      games: [
        {
          ...common,
          id: 'open',
          created: true,
          code: '000001',
          session: '000001-olena',
          status: 'paused',
          outcome: null,
        },
        {
          ...common,
          id: 'done',
          created: false,
          code: '000002',
          session: '000002-maks',
          status: 'finished',
          outcome: 'loss',
          winner: 'Бот1 (Бот)',
          reason: 'Добровільна здача',
        },
      ],
      stats: { win: 0, loss: 1, cancelled: 0, total: 1, winRate: 0 },
    });
    fixture.detectChanges();
    expect(root.textContent).toContain('01:01:01');
    expect(root.textContent).toContain('0%');
    expect(root.textContent).toContain('Продовжити гру');
    const tabs = root.querySelectorAll<HTMLButtonElement>('[role=tab]');
    tabs[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    fixture.detectChanges();
    expect(tabs[1]!.getAttribute('aria-selected')).toBe('true');
    expect(root.textContent).toContain('Добровільна здача');
    expect(root.textContent).toContain('Бот1 (Бот)');
    expect(root.textContent).not.toContain('Продовжити гру');
    expect(root.querySelector('a[href="/games/000002-maks"]')).toBeTruthy();
    expect(localStorage.getItem('emw.game.done')).toBeNull();
  });

  it('E06. Після помилки можна оновити історію без ділення на нуль', () => {
    const { http, fixture, root, load } = mount();
    load.flush(guest);
    fixture.detectChanges();
    http.expectOne('/api/profile/games').flush(null, { status: 503, statusText: 'Unavailable' });
    fixture.detectChanges();
    root.querySelector<HTMLButtonElement>('emw-game-history button')!.click();
    http
      .expectOne('/api/profile/games')
      .flush({ games: [], stats: { win: 0, loss: 0, cancelled: 0, total: 0, winRate: null } });
    fixture.detectChanges();
    expect(root.textContent).toContain('Ще немає результатів');
    expect(root.textContent).not.toMatch(/NaN|Infinity/);
    expect(root.querySelector('.stats__pie')).toBeNull();
  });

  it('не відновлює профіль з локальної копії і не показує успіх без cookie', () => {
    localStorage.setItem('emw.nickname', 'Ніка');
    const { http, fixture, root, input, submit, load } = mount();
    load.flush(null);
    fixture.detectChanges();
    expect(input().value).toBe('');
    expect(localStorage.getItem('emw.nickname')).toBeNull();
    submit('Олена');
    http.expectOne({ url, method: 'POST' }).flush(guest);
    http.expectOne({ url, method: 'GET' }).flush(null);
    fixture.detectChanges();
    expect(root.querySelector('[role=alert]')?.textContent).toContain('cookie');
    expect(root.querySelector('h2')).toBeNull();
    root.querySelector('button')!.click();
    http.expectOne({ url, method: 'GET' }).flush(null);
    fixture.detectChanges();
    expect(input().value).toBe('');
  });
});
