import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AvailableGames } from './available-games';

describe('Доступні партії', () => {
  it('показує окреме посилання для кожної партії та приховує порожній список', () => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    const fixture = TestBed.createComponent(AvailableGames);
    const root: HTMLElement = fixture.nativeElement;
    fixture.detectChanges();
    expect(root.querySelector('section')).toBeNull();

    fixture.componentRef.setInput('games', [
      { id: 'first', label: 'Партія #008251', session: '008251-test' },
      { id: 'second', label: 'Партія #000123', session: '000123-test' },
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

    fixture.componentRef.setInput('games', []);
    fixture.detectChanges();
    expect(root.querySelector('section')).toBeNull();
  });
});
