import { DatePipe } from '@angular/common';
import { afterNextRender, Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import type { ProfileGames } from '../../../contracts/game-entry';
import { GameService } from '../game/game-service';
import { duration, outcomes } from '../game/result-format';

@Component({
  selector: 'emw-game-history',
  imports: [RouterLink, DatePipe],
  templateUrl: './game-history.html',
  styleUrl: './game-history.scss',
})
export class GameHistory {
  private readonly service = inject(GameService);
  private readonly destroy = inject(DestroyRef);
  protected readonly history = signal<ProfileGames | null>(null);
  protected readonly failed = signal(false);
  protected readonly created = signal(true);
  protected readonly labels = outcomes;
  protected readonly duration = duration;
  protected readonly statuses = {
    waiting: 'Очікування старту',
    paused: 'На паузі',
    active: 'Гра триває',
    finished: 'Завершено',
    cancelled: 'Скасовано',
  };
  protected readonly groups = computed(() => {
    const games = this.history()?.games.filter((g) => g.created === this.created()) ?? [];
    return [
      { title: 'У процесі', games: games.filter((g) => !g.outcome) },
      { title: 'Завершені', games: games.filter((g) => g.outcome) },
    ];
  });
  protected readonly chart = computed(() => {
    const stats = this.history()?.stats;
    if (!stats?.total) return null;
    const wins = (stats.win * 100) / stats.total;
    const played = ((stats.win + stats.loss) * 100) / stats.total;
    return { wins: wins + '%', played: played + '%' };
  });
  protected readonly rate = computed(() =>
    this.history()?.stats.winRate?.toLocaleString('uk-UA', { maximumFractionDigits: 2 }),
  );
  constructor() {
    afterNextRender(() => this.load());
  }
  protected load() {
    this.failed.set(false);
    this.service
      .history()
      .pipe(takeUntilDestroyed(this.destroy))
      .subscribe({
        next: (data) => {
          this.history.set(data);
          this.created.set(!data.games.length || data.games.some((g) => g.created));
          // E05. Якщо завершення відбулося за відсутності гравця, прибрати
          // його стару робочу копію, не зачіпаючи інші активні сесії.
          try {
            for (const game of data.games)
              if (game.outcome) localStorage.removeItem('emw.game.' + game.id);
          } catch {
            /* Серверна історія доступна і без localStorage. */
          }
        },
        error: () => this.failed.set(true),
      });
  }
  protected navigate(event: KeyboardEvent) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const created = event.key === 'Home' || (event.key !== 'End' && !this.created());
    this.created.set(created);
    const tabs = event.currentTarget as HTMLElement;
    tabs.querySelectorAll<HTMLButtonElement>('button')[created ? 0 : 1]?.focus();
  }
}
