import {
  Component,
  computed,
  input,
  linkedSignal,
  output,
  effect,
  viewChild,
  ElementRef,
  signal,
} from '@angular/core';
import type { BoardStats, GameSnapshot, TurnIntent } from '../../../../contracts/game-sync';
import { listings } from './board-data';

const numbers = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 });

@Component({
  selector: 'emw-player-panel',
  templateUrl: './player-panel.html',
  styleUrl: './player-panel.scss',
})
export class PlayerPanel {
  readonly sale = output<TurnIntent>();
  private readonly panel = viewChild.required<ElementRef<HTMLDialogElement>>('panel');
  private readonly submitted = signal<string | null>(null);
  protected readonly confirming = linkedSignal(() => {
    this.preview();
    return false;
  });
  private readonly roll = computed(
    () => this.game().turn?.allowed.find((a) => a.intent.type === 'roll')?.intent.stepId,
  );
  constructor() {
    effect(() => {
      const previous = this.submitted();
      if (!previous || this.disabled() || previous === this.roll()) return;
      this.submitted.set(null);
      if (this.canSell()) this.preview.set({ name: '', quantity: '' });
      else if (this.panel().nativeElement.open) this.panel().nativeElement.close();
    });
  }
  protected confirmSale() {
    const stepId = this.roll(),
      item = this.preview();
    if (!this.confirming() || !this.canSell() || !stepId || !item) return;
    this.submitted.set(stepId);
    this.sale.emit({
      type: 'sell-shares',
      stepId,
      company: item.name,
      quantity: Number(item.quantity),
    });
  }
  protected details(name: string, quantity: string, count: number, buyback: number) {
    const n = Number(quantity),
      left = count - n,
      paid = n * buyback;
    const repaid = Math.min(paid * 100, this.stats().debtCents);
    return {
      n,
      left,
      paid,
      loss: paid / 4,
      cost: paid * 1.25,
      repaid: repaid / 100,
      debt: (this.stats().debtCents - repaid) / 100,
      added: (paid * 100 - repaid) / 100,
      loseOffice: left < 1020 && this.stats().directorships?.includes(name),
    };
  }
  readonly game = input.required<GameSnapshot>();
  readonly stats = input.required<BoardStats>();
  readonly disabled = input.required<boolean>();
  protected readonly mine = computed(
    () => this.game().session?.currentId === this.game().participantId,
  );
  protected readonly actor = computed(() =>
    this.game().participants.find((p) => p.id === this.game().session?.currentId),
  );
  protected readonly packages = computed(() =>
    listings.flatMap(({ name, price, code }) => {
      const count = this.stats().shares[name] ?? 0;
      // F12. 2 000 акцій у компанії, банк викуповує за 80% ціни.
      return code || !count ? [] : [{ name, count, percent: count / 20, buyback: price * 0.8 }];
    }),
  );
  protected readonly tenders = computed(() => {
    const owned = this.stats().tenders;
    return listings.filter(
      ({ name, code }) => code && (owned.includes(name) || owned.includes(code)),
    );
  });
  protected readonly total = computed(() => this.tenders().reduce((sum, t) => sum + t.price, 0));
  protected readonly canSell = computed(
    () =>
      this.game().status === 'active' &&
      this.mine() &&
      this.game().turn?.phase === 'before-roll' &&
      this.stats().canSellShares &&
      this.packages().length > 0 &&
      !this.disabled(),
  );
  // F12. Подія активності оновлює версію навіть під час введення кількості.
  // Скидаємо вибір лише при зміні пакетів або втраті права дії.
  private readonly selectionKey = computed(() =>
    this.canSell()
      ? JSON.stringify([
          this.roll(),
          this.packages(),
          this.stats().debtCents,
          this.stats().directorships,
        ])
      : null,
  );
  protected readonly preview = linkedSignal({
    source: this.selectionKey,
    computation: (): { name: string; quantity: string } | null => null,
  });
  protected format(value: number) {
    return numbers.format(value);
  }
  protected payout(quantity: string, count: number, price: number) {
    const n = Number(quantity);
    return /^\d+$/.test(quantity) && n >= 1 && n <= count ? this.format(n * price) : null;
  }
}
