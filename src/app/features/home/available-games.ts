import { afterNextRender, Component, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import type { GameLink } from '../../../contracts/game-entry';
import { GameService } from '../game/game-service';

@Component({
  selector: 'emw-available-games',
  imports: [RouterLink],
  template: `
    @if (games().length) {
      <section aria-labelledby="available-games-heading">
        <h2 id="available-games-heading">Доступні партії</h2>
        <ul class="games">
          @for (game of games(); track game.id) {
            <li class="games__row">
              <span>Партія #{{ game.code }}</span>
              <a
                [routerLink]="['/games', game.session]"
                [attr.aria-label]="'Продовжити гру — Партія #' + game.code"
              >
                Продовжити гру
              </a>
            </li>
          }
        </ul>
      </section>
    }
    @if (failed()) {
      <p role="status">Не вдалося завантажити доступні партії.</p>
      <button type="button" class="button button--accent" (click)="load()">
        Спробувати ще раз
      </button>
    }
  `,
  styleUrl: './available-games.scss',
})
export class AvailableGames {
  protected readonly games = signal<GameLink[]>([]);
  protected readonly failed = signal(false);
  private readonly service = inject(GameService);
  private readonly destroyRef = inject(DestroyRef);
  constructor() {
    // E05. Завантажуємо персональні посилання тільки в браузері після пререндеру.
    afterNextRender(() => this.load());
  }
  protected load() {
    this.failed.set(false);
    this.service
      .list()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (games) => this.games.set(games),
        error: () => this.failed.set(true),
      });
  }
}
