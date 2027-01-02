import { DatePipe } from '@angular/common';
import { Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { GameEntry } from '../../../contracts/game-entry';
import { duration, outcomes } from './result-format';

@Component({
  selector: 'emw-game-report',
  imports: [DatePipe, RouterLink],
  templateUrl: './game-report.html',
  styleUrl: './game-report.scss',
})
export class GameReport {
  readonly game = input.required<GameEntry>();
  protected readonly outcomes = outcomes;
  protected readonly duration = duration;
  protected readonly money = (cents: number) =>
    (cents / 100).toLocaleString('uk-UA', { maximumFractionDigits: 2 });
  protected readonly rows = computed(
    () =>
      this.game().report?.rows.map((row) => ({
        ...row,
        packages: Object.entries(row.shares)
          .filter(([, count]) => count > 0)
          .map(([name, count]) => name + ' × ' + count),
      })) ?? [],
  );
  protected readonly winner = computed(() => this.rows().find((r) => r.outcome === 'win'));
}
