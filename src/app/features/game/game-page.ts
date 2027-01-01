import { DatePipe } from '@angular/common';
import { Component, DestroyRef, effect, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { catchError, distinctUntilChanged, EMPTY, map, merge, Subject, switchMap } from 'rxjs';
import { GameService } from './game-service';
import type { GameEntry } from '../../../contracts/game-entry';
import { GameSync } from './game-sync';
import { Room } from './room';

@Component({
  selector: 'emw-game-page',
  host: {
    '(pointerdown)': 'sync.activity($event)',
    '(keydown)': 'sync.activity($event)',
    '(wheel)': 'sync.activity($event)',
  },
  imports: [DatePipe, RouterLink, Room],
  styleUrl: './game-page.scss',
  template: `
    <h1>{{ sync.snapshot() ? states[sync.snapshot()!.status] : 'Гра' }}</h1>
    @if (entry()?.outcome; as outcome) {
      <h2>Результат партії #{{ entry()?.code }}</h2>
      <p>{{ outcomes[outcome] }}</p>
      @if (entry()?.reason; as reason) {
        <p>{{ reason }}</p>
      }
      @if (entry()?.summary; as summary) {
        <p>{{ summary }}</p>
      }
      <a routerLink="/profile">До профілю</a>
    } @else {
      @if (sync.snapshot(); as current) {
        @if (current.waiting) {
          <div class="game-code">
            <strong>Код гри #{{ entry()?.code }}</strong>
            <button type="button" class="button" (click)="copy()">Скопіювати</button>
          </div>
          <span role="status">{{ copyStatus() }}</span>
        }
        <emw-room
          [game]="current"
          [offset]="sync.offset()"
          [disabled]="sync.status() !== 'connected' || sync.saving()"
          (action)="sync.send($event)"
        />
      }
      <div role="status">
        @switch (sync.status()) {
          @case ('idle') {
            <p>{{ failed() ? 'Не вдалося перевірити участь.' : 'Перевіряємо участь…' }}</p>
          }
          @case ('loading') {
            <p>Оновлюємо стан партії…</p>
          }
          @case ('offline') {
            <p>Зв’язок втрачено. Дії тимчасово недоступні.</p>
          }
          @case ('denied') {
            <p>Не вдалося підтвердити участь у партії.</p>
          }
          @case ('failed') {
            <p>Не вдалося отримати стан партії.</p>
          }
          @case ('connected') {
            <p>{{ sync.saving() ? 'Зберігаємо зміни…' : 'Зв’язок установлено.' }}</p>
          }
        }
        @if (sync.notice()) {
          <p>{{ sync.notice() }}</p>
        }
        @if (sync.storageWarning()) {
          <p>Проблема з локальною копією. Використовуємо дані сервера.</p>
        }
      </div>
      @if (failed()) {
        <button class="button button--accent" type="button" (click)="retry.next()">
          Спробувати ще раз
        </button>
      }
      @if (sync.snapshot(); as game) {
        <p>
          Версія {{ game.version }}. Останнє збереження
          <time [attr.datetime]="game.savedAt">{{
            game.savedAt | date: 'dd.MM.yyyy, HH:mm:ss'
          }}</time>
        </p>
      }
      @if (sync.status() === 'failed' || sync.status() === 'offline') {
        <button class="button button--accent" type="button" (click)="sync.refresh()">
          Відновити зв’язок
        </button>
      }
    }
  `,
})
export class GamePage {
  protected readonly sync = new GameSync();
  protected readonly entry = signal<GameEntry | null>(null);
  protected readonly failed = signal(false);
  protected readonly retry = new Subject<void>();
  protected readonly copyStatus = signal('');
  protected readonly outcomes = { win: 'Перемога', loss: 'Поразка', cancelled: 'Партію скасовано' };
  protected readonly states = {
    waiting: 'Очікування старту',
    paused: 'Очікує продовження',
    active: 'Гра триває',
  };

  constructor() {
    const route = inject(ActivatedRoute);
    const router = inject(Router);
    const games = inject(GameService);
    const deny = () => router.navigateByUrl('/404', { replaceUrl: true });
    effect(() => {
      if (this.sync.status() === 'result') this.retry.next();
      if (this.sync.status() === 'denied') void deny();
      if (this.sync.status() === 'closed') void router.navigateByUrl('/', { replaceUrl: true });
    });
    merge(
      route.paramMap.pipe(
        map((params) => params.get('session')),
        distinctUntilChanged(),
      ),
      this.retry.pipe(map(() => route.snapshot.paramMap.get('session'))),
    )
      .pipe(
        switchMap((session) => {
          this.sync.close();
          this.entry.set(null);
          this.failed.set(false);
          this.copyStatus.set('');
          return games.resolve(session).pipe(
            catchError((error: HttpErrorResponse) => {
              if (error.status === 404) void deny();
              else this.failed.set(true);
              return EMPTY;
            }),
          );
        }),
        takeUntilDestroyed(),
      )
      .subscribe((game) => {
        if (!route.snapshot.paramMap.has('session')) {
          void router.navigate(['/games', game.session], { replaceUrl: true });
          return;
        }
        this.entry.set(game);
        if (game.outcome) {
          // F03. Підсумок показуємо без ігрового з’єднання й без відновлення активів.
          try {
            localStorage.removeItem('emw.game.' + game.id);
          } catch {
            /* Доступ до історії надає сервер. */
          }
        } else this.sync.open(game.session);
      });
    inject(DestroyRef).onDestroy(() => this.sync.close());
  }

  protected async copy() {
    const game = this.entry();
    if (!game) return;
    try {
      await navigator.clipboard.writeText(game.code);
      this.copyStatus.set('Код скопійовано.');
    } catch {
      this.copyStatus.set('Виділіть код і скопіюйте його вручну.');
    }
  }
}
