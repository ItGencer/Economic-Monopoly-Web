import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AvailableGames } from './available-games';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';

describe('Доступні партії', () => {
  it('показує окреме посилання для кожної партії та приховує порожній список', () => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()],
    });
    const fixture = TestBed.createComponent(AvailableGames);
    const root: HTMLElement = fixture.nativeElement;
    fixture.detectChanges();
    expect(root.querySelector('section')).toBeNull();

    const http = TestBed.inject(HttpTestingController);
    http.expectOne('/api/games').flush([
      { id: 'first', code: '008251', session: '008251-test' },
      { id: 'second', code: '000123', session: '000123-test' },
    ]);
    fixture.detectChanges();
    const links = root.querySelectorAll('li a');
    expect(Array.from(links, (link) => link.getAttribute('href'))).toEqual([
      '/games/008251-test',
      '/games/000123-test',
    ]);
    expect(Array.from(links, (link) => link.getAttribute('aria-label'))).toEqual([
      'Продовжити гру — Партія #008251',
      'Продовжити гру — Партія #000123',
    ]);

    const second = TestBed.createComponent(AvailableGames);
    second.detectChanges();
    http.expectOne('/api/games').flush([]);
    second.detectChanges();
    expect(second.nativeElement.querySelector('section')).toBeNull();
    http.verify();
  });
});
