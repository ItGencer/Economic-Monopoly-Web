import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter, Router } from '@angular/router';
import { vi } from 'vitest';
import { PlayPage } from './play-page';

describe('Форми участі за E03 і F02', () => {
  function mount(mode: 'join' | 'create') {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    const fixture = TestBed.createComponent(PlayPage);
    const root: HTMLElement = fixture.nativeElement;
    function switchMode(next: string) {
      fixture.componentRef.setInput('mode', next);
      fixture.detectChanges();
    }
    switchMode(mode);

    function fill(id: string, value: string) {
      const control = root.querySelector<HTMLInputElement | HTMLSelectElement>('#' + id)!;
      control.value = value;
      control.dispatchEvent(
        new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }),
      );
      fixture.detectChanges();
    }

    function submit() {
      root.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
      fixture.detectChanges();
    }

    function expectError(id: string, errorId: string) {
      const field = root.querySelector('#' + id)!;
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(field.getAttribute('aria-describedby')?.split(' ')).toContain(errorId);
      expect(root.querySelector('#' + errorId)?.getAttribute('role')).toBe('alert');
    }

    const status = () => root.querySelector('[role="status"]')!.textContent.trim();
    const http = TestBed.inject(HttpTestingController);
    function request() {
      http.expectOne('/api/profile').flush({ id: 'a', nickname: 'Гравець' });
      return http.expectOne('/api/games');
    }
    return { root, fill, submit, switchMode, status, expectError, http, fixture, request };
  }

  it('підставляє підтверджений нікнейм, якщо гравець ще не редагував поле', () => {
    const { root } = mount('join');
    TestBed.inject(HttpTestingController)
      .expectOne('/api/profile')
      .flush({ id: 'a', nickname: 'Ірина' });
    expect(root.querySelector<HTMLInputElement>('#nickname')!.value).toBe('Ірина');
  });

  it('зберігає введений нікнейм під час завантаження профілю', () => {
    const { root, fill } = mount('create');
    fill('nickname', 'Олена');
    TestBed.inject(HttpTestingController)
      .expectOne('/api/profile')
      .flush({ id: 'b', nickname: 'Ірина' });
    expect(root.querySelector<HTMLInputElement>('#nickname')!.value).toBe('Олена');
  });

  it('пояснює помилки обох полів і фокусує перше некоректне поле', () => {
    const { root, fill, submit, expectError } = mount('join');
    fill('nickname', '   ');
    submit();
    expectError('nickname', 'nickname-error');
    expectError('game-code', 'code-error');
    expect(document.activeElement).toBe(root.querySelector('#nickname'));
    fill('nickname', 'Олена');
    submit();
    expect(root.querySelector('#nickname-error')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('#game-code'));
  });

  it('розрізняє помилку формату й відсутню партію та дозволяє виправлення', () => {
    const { root, fill, submit, expectError, http, fixture, request } = mount('join');
    http.expectOne('/api/profile').flush(null);
    fill('nickname', 'Гравець');
    for (const invalid of ['8251', '0082510', '##008251', '00 8251', '00825a', '008251#']) {
      fill('game-code', invalid);
      submit();
      expectError('game-code', 'code-error');
      expect(root.querySelector('#code-error')!.textContent).toContain('6 цифр');
    }
    fill('game-code', '000000');
    submit();
    request().flush({ status: 'missing' });
    fixture.detectChanges();
    expectError('game-code', 'code-error');
    expect(root.querySelector('#code-error')!.textContent).toContain('не знайдено');
    fill('game-code', '008251');
    expect(root.querySelector('[aria-invalid="true"]')).toBeNull();
  });

  it('передає код без #, блокує повтор під час запиту, показує заповнену кімнату й відмову', () => {
    const { root, fill, submit, http, request, fixture, status } = mount('join');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    http.expectOne('/api/profile').flush({ id: 'a', nickname: 'Гравець' });
    for (const code of ['008251', '#008251']) {
      fill('game-code', code);
      submit();
      submit();
      const req = request();
      expect(req.request.body.code).toBe('008251');
      expect(root.querySelector('button:disabled')).toBeTruthy();
      req.flush({ status: code.startsWith('#') ? 'denied' : 'full' });
      fixture.detectChanges();
      if (code === '008251') expect(status()).toBe('У партії немає вільних місць');
    }
    expect(navigate).toHaveBeenCalledWith('/404');
    http.verify();
  });

  it('вимагає складності, підтверджує нову cookie і відкриває тільки серверну адресу', () => {
    const { fill, submit, http, expectError } = mount('create');
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    http.expectOne('/api/profile').flush(null);
    fill('nickname', 'Олена');
    submit();
    expectError('bot-level', 'level-error');
    fill('bot-level', 'high');
    submit();
    http.expectOne('/api/profile').flush(null);
    const guest = { id: 'a', nickname: 'Олена' };
    http.expectOne({ url: '/api/profile', method: 'POST' }).flush(guest);
    http.expectNone('/api/games');
    http.expectOne('/api/profile').flush(guest);
    const req = http.expectOne('/api/games');
    expect(req.request.body).toEqual({
      actionId: expect.any(String),
      mode: 'create',
      level: 'high',
    });
    req.flush({ status: 'open', session: '008251-олена' });
    expect(navigate).toHaveBeenCalledWith(['/games', '008251-олена']);
  });

  it('після втрати відповіді зберігає ID, показує ліміт і скидає помилки при зміні форми', () => {
    const { root, fill, submit, http, request, fixture, switchMode, status } = mount('create');
    http.expectOne('/api/profile').flush({ id: 'a', nickname: 'Гравець' });
    fill('bot-level', 'medium');
    submit();
    const first = request();
    first.flush(null, { status: 503, statusText: 'Unavailable' });
    fixture.detectChanges();
    expect(status()).toContain('Спробуйте');
    submit();
    const second = request();
    expect(second.request.body).toEqual(first.request.body);
    second.flush({ status: 'limit' });
    fixture.detectChanges();
    expect(status()).toContain('три незавершені');
    switchMode('join');
    expect(root.querySelector<HTMLInputElement>('#nickname')!.value).toBe('Гравець');
    expect(root.querySelector<HTMLInputElement>('#game-code')!.value).toBe('');
    expect(status()).not.toContain('три незавершені');
  });
});
