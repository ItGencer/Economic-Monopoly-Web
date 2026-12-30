import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { By } from '@angular/platform-browser';
import { provideRouter, Router, RouterOutlet, withComponentInputBinding } from '@angular/router';
import { App } from './app';
import { routes } from './app.routes';

describe('App', () => {
  function mount() {
    TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideRouter(routes, withComponentInputBinding()),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });

    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const menu = root.querySelector('details')!;
    const toggle = menu.querySelector('summary')!;
    return { fixture, root, menu, toggle, router: TestBed.inject(Router) };
  }

  it('містить один вихід для маршруту в спільній оболонці', () => {
    const { fixture, root, menu } = mount();
    expect(fixture.debugElement.queryAll(By.directive(RouterOutlet))).toHaveLength(1);
    expect(root.querySelectorAll('main')).toHaveLength(1);
    expect(root.querySelector('main router-outlet')).toBeTruthy();
    expect(root.querySelector('header nav[aria-label] details')).toBe(menu);
    expect(root.querySelector('footer a')?.getAttribute('href')).toBe('/rules');
    expect(menu.open).toBe(false);
  });

  it('закриває меню через Escape і повертає фокус на перемикач', () => {
    const { menu, toggle } = mount();
    toggle.click();
    expect(menu.open).toBe(true);
    const link = menu.querySelector('a')!;
    link.focus();
    expect(document.activeElement).toBe(link);
    link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(toggle);
  });

  it('закривається поза меню і зберігає новий фокус', () => {
    const { root, menu, toggle } = mount();
    toggle.click();
    root.querySelector('main')!.click();
    expect(menu.open).toBe(false);
    toggle.click();
    const footerLink = root.querySelector<HTMLAnchorElement>('footer a')!;
    footerLink.focus();
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(footerLink);
  });

  it('позначає поточну сторінку й закриває меню навіть за повторного переходу', async () => {
    const { fixture, menu, toggle, router } = mount();
    for (const path of ['/rules', '/play?mode=join', '/play?mode=join']) {
      toggle.click();
      expect(menu.open).toBe(true);
      await router.navigateByUrl(path);
      await fixture.whenStable();
      expect(menu.open).toBe(false);
      const current = menu.querySelectorAll('a[aria-current="page"]');
      expect(current).toHaveLength(1);
      expect(current.item(0).getAttribute('href')).toBe(path.split('?')[0]);
    }
  });
});
