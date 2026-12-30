import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Meta, Title } from '@angular/platform-browser';
import { provideRouter, Router, TitleStrategy, withComponentInputBinding } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from './app.routes';
import { PageTitleStrategy } from './page-title-strategy';
import { GameSync } from './features/game/game-sync';
import { vi } from 'vitest';

describe('Маршрути сайту', () => {
  beforeEach(() => {
    vi.spyOn(GameSync.prototype, 'open').mockImplementation(() => {});
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter(routes, withComponentInputBinding()),
        { provide: TitleStrategy, useClass: PageTitleStrategy },
      ],
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('оновлює заголовок, опис та індексацію без перезавантаження', async () => {
    const harness = await RouterTestingHarness.create();
    const meta = TestBed.inject(Meta);
    const titles = new Set<string>();
    const descriptions = new Set<string>();

    for (const [url, heading, indexable] of [
      ['/', 'Бізнес монополія', true],
      ['/play?mode=join', 'Створення та приєднання', false],
      ['/profile', 'Особисті дані', false],
      ['/games', 'Гра', false],
      ['/unknown/path', '404', false],
      ['/rules', 'Правила гри', true],
    ] as const) {
      await harness.navigateByUrl(url);
      expect(harness.routeNativeElement?.querySelector('h1')?.textContent).toContain(heading);
      const title = TestBed.inject(Title).getTitle();
      expect(title).toContain(heading);
      titles.add(title);
      const [description] = meta.getTags('name="description"');
      expect(meta.getTags('name="description"')).toHaveLength(1);
      expect(description?.content).toBeTruthy();
      descriptions.add(description?.content ?? '');
      expect(meta.getTags('name="robots"').map((tag) => tag.content)).toEqual(
        indexable ? [] : ['noindex'],
      );
    }

    expect(titles.size).toBe(6);
    expect(descriptions.size).toBe(6);
  });

  it('F03. Показує нейтральну 404 та повертає на головну без параметрів сесії', async () => {
    const harness = await RouterTestingHarness.create('/rules');
    const router = TestBed.inject(Router);
    for (const url of ['/404', '/games/008251-gencer/extra?nickname=private-test#details']) {
      await harness.navigateByUrl(url);
      const page = harness.routeNativeElement!;
      expect(page.querySelector('h1')?.textContent).toContain('404');
      expect(page.innerHTML + document.head.innerHTML).not.toMatch(/008251|gencer|private-test/);
      expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe(
        'noindex',
      );

      const home = page.querySelector<HTMLAnchorElement>('a[href="/"]')!;
      expect(home.textContent.trim()).toBe('На головну');
      home.click();
      await harness.fixture.whenStable();
      expect(router.url).toBe('/');
      expect(harness.routeNativeElement?.querySelector('h1')?.textContent).toBe('Бізнес монополія');
      expect(document.querySelector('meta[name="robots"]')).toBeNull();
    }
  });

  it('виділяє лише обраний розділ правил і скидає позначку при поверненні до змісту', async () => {
    const harness = await RouterTestingHarness.create('/rules');
    for (const fragment of ['shares', 'auction', 'contents']) {
      await harness.navigateByUrl('/rules#' + fragment);
      const current = harness.routeNativeElement!.querySelectorAll(
        'nav a[aria-current="location"]',
      );
      expect(Array.from(current, (link) => link.getAttribute('href'))).toEqual(
        fragment === 'contents' ? [] : ['/rules#' + fragment],
      );
    }
  });

  it('веде з головної до вибраної форми на спільній сторінці', async () => {
    const harness = await RouterTestingHarness.create();
    const router = TestBed.inject(Router);
    for (const [mode, label, field] of [
      ['join', 'Доєднатись до гри', 'input#game-code'],
      ['create', 'Створити гру', 'select#bot-level'],
    ] as const) {
      await harness.navigateByUrl('/');
      const action = harness.routeNativeElement!.querySelector<HTMLAnchorElement>(
        `a[href="/play?mode=${mode}"]`,
      )!;
      expect(action.textContent.trim()).toBe(label);
      action.click();
      await harness.fixture.whenStable();
      expect(router.url).toBe(`/play?mode=${mode}`);
      const form = harness.routeNativeElement!.querySelector('form')!;
      expect(form.querySelector('legend')?.textContent).toBe(label);
      expect(form.querySelector(field)).toBeTruthy();
      expect(form.querySelector('fieldset')?.disabled).toBe(false);
      expect(form.querySelector('input#nickname:enabled')).toBeTruthy();
      expect(form.querySelector('button[type="submit"]:enabled')).toBeTruthy();
    }
  });

  it('оновлює режим і скидає його за відсутності однозначного вибору', async () => {
    const harness = await RouterTestingHarness.create('/play?mode=create');
    await harness.navigateByUrl('/play?mode=join');
    expect(harness.routeNativeElement?.querySelector('#game-code')).toBeTruthy();
    expect(harness.routeNativeElement?.querySelector('#bot-level')).toBeNull();
    for (const url of ['/play', '/play?mode=invalid', '/play?mode=create&mode=join']) {
      await harness.navigateByUrl(url);
      expect(harness.routeNativeElement?.querySelector('form')).toBeNull();
      expect(harness.routeNativeElement?.querySelectorAll('a')).toHaveLength(2);
    }
  });

  it('не створює списку партій з параметрів публічної адреси', async () => {
    const harness = await RouterTestingHarness.create('/?games=008251-gencer&session=private');
    expect(harness.routeNativeElement?.querySelector('a[href^="/games"]')).toBeNull();
    expect(harness.routeNativeElement?.textContent).not.toMatch(/008251|gencer|private/);
  });

  it('F03. Показує власний результат без підключення або переходить на 404 за відмови', async () => {
    const harness = await RouterTestingHarness.create('/games/008251-test');
    const http = TestBed.inject(HttpTestingController);
    http
      .expectOne('/api/games/008251-test/entry')
      .flush({ code: '008251', id: 'game', session: '008251-test', outcome: 'loss' });
    harness.detectChanges();
    expect(harness.routeNativeElement?.textContent).toContain('Поразка');
    expect(GameSync.prototype.open).not.toHaveBeenCalled();
    await harness.navigateByUrl('/games/123456-test');
    http
      .expectOne('/api/games/123456-test/entry')
      .flush(null, { status: 404, statusText: 'Not Found' });
    await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/404');
    expect(GameSync.prototype.open).not.toHaveBeenCalled();
  });

  it('F03. Загальний вхід запитує останню адресу на сервері, а не в параметрах запиту', async () => {
    const harness = await RouterTestingHarness.create('/games?session=123456-test');
    const http = TestBed.inject(HttpTestingController);
    const game = { id: 'a', session: '008251-test', code: '008251', outcome: null };
    http.expectOne('/api/games/latest').flush(game);
    await harness.fixture.whenStable();
    expect(TestBed.inject(Router).url).toBe('/games/008251-test');
    http.expectOne('/api/games/008251-test/entry').flush(game);
    expect(GameSync.prototype.open).toHaveBeenCalledWith(game.session);
  });

  it('зберігає початкові нулі адреси E03 і не розкриває параметри в тексті чи метаданих', async () => {
    const harness = await RouterTestingHarness.create('/games/008251-gencer');
    const route = TestBed.inject(Router).routerState.snapshot.root.firstChild;
    expect(route?.paramMap.get('session')).toBe('008251-gencer');
    expect(route?.routeConfig?.loadComponent).toBeDefined();
    expect(harness.routeNativeElement?.querySelector('h1')?.textContent).toBe('Гра');
    expect(harness.routeNativeElement?.textContent).not.toMatch(/008251|gencer/);
    expect(document.head.innerHTML).not.toMatch(/008251|gencer/);
  });
});
