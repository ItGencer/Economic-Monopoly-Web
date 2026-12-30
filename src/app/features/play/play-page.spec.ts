import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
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
    return { root, fill, submit, switchMode, status, expectError };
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
    const { root, fill, submit, expectError, status } = mount('join');
    fill('nickname', 'Гравець');
    for (const invalid of ['8251', '0082510', '##008251', '00 8251', '00825a', '008251#']) {
      fill('game-code', invalid);
      submit();
      expectError('game-code', 'code-error');
      expect(root.querySelector('#code-error')!.textContent).toContain('6 цифр');
    }
    fill('game-code', '000000');
    submit();
    expectError('game-code', 'code-error');
    expect(root.querySelector('#code-error')!.textContent).toContain('не знайдено');
    fill('game-code', '008251');
    expect(root.querySelector('[aria-invalid="true"]')).toBeNull();
    submit();
    expect(status()).toContain('#008251');
  });

  it('приймає обидва записи коду й не повторює перевірку до редагування', () => {
    const { root, fill, submit, status } = mount('join');
    fill('nickname', 'Гравець');
    const results = ['008251', '#008251'].map((code) => {
      fill('game-code', code);
      expect(root.querySelector('button:enabled')).toBeTruthy();
      submit();
      expect(root.querySelector('button:disabled')).toBeTruthy();
      expect(status()).toContain('#008251');
      expect(status()).toContain('підтвердження сервера');
      return status();
    });
    expect(results[0]).toBe(results[1]);
    expect(root.querySelector('a[href^="/games"]')).toBeNull();
  });

  it('вимагає вибору складності та перевіряє кожен рівень без створення партії', () => {
    const { root, fill, submit, status, expectError } = mount('create');
    fill('nickname', 'Гравець');
    submit();
    expectError('bot-level', 'level-error');
    expect(document.activeElement).toBe(root.querySelector('#bot-level'));
    for (const [value, label] of [
      ['low', 'низька'],
      ['medium', 'середня'],
      ['high', 'висока'],
    ] as const) {
      fill('bot-level', value);
      submit();
      expect(root.querySelector('#level-error')).toBeNull();
      expect(status()).toContain(label);
      expect(status()).toContain('Партію не створено');
    }
  });

  it('при зміні режиму залишає тільки нікнейм, скидає помилки й результати', () => {
    const { root, fill, submit, switchMode, status } = mount('join');
    fill('nickname', 'Ніка');
    fill('game-code', '111111');
    submit();
    switchMode('create');
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(root.querySelector<HTMLInputElement>('#nickname')!.value).toBe('Ніка');
    fill('bot-level', 'low');
    submit();
    expect(status()).toContain('Налаштування перевірено');
    switchMode('join');
    expect(root.querySelector<HTMLInputElement>('#game-code')!.value).toBe('');
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(status()).toContain('Тестовий режим');
  });
});
