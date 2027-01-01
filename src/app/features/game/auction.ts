import { Component, computed, input, linkedSignal, output, untracked } from '@angular/core';
import type { AuctionIntent, AuctionView, GameSnapshot } from '../../../contracts/game-sync';

const number = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 });

@Component({
  selector: 'emw-auction',
  templateUrl: './auction.html',
  styleUrl: './auction.scss',
})
export class Auction {
  readonly game = input.required<GameSnapshot>();
  readonly now = input.required<number>();
  readonly disabled = input.required<boolean>();
  readonly action = output<AuctionIntent>();
  protected readonly trade = computed(() => this.game().turn?.auction);
  protected readonly actor = computed(() => this.game().participantId);
  protected readonly balance = computed(() => this.game().stats?.balanceCents ?? 0);
  protected readonly seconds = computed(() => {
    const ms = this.trade()?.remainingMs;
    const since = this.game().session?.runningSince;
    if (ms == null) return null;
    return Math.max(
      0,
      Math.ceil((ms - (since == null ? 0 : Math.max(0, this.now() - since))) / 1000),
    );
  });
  protected readonly locked = computed(() => this.disabled() || this.seconds() === 0);
  protected readonly minimum = computed(() => {
    const t = this.trade();
    if (!t || !t.waiting.includes(this.actor()) || t.stage === 'draw') return 0;
    if (t.stage === 'list') return 20;
    return t.leader ? t.bids[t.leader]! + t.price * 100 : this.lot(t, this.actor()) * t.price * 100;
  });
  // S03. Чужа закрита відповідь оновлює версію, але не введену суму.
  protected readonly field = linkedSignal({
    source: computed(() => this.trade()?.stepId),
    computation: () =>
      untracked(() => String(this.minimum() / (this.trade()?.stage === 'list' ? 1 : 100))),
  });
  protected readonly value = computed(() => {
    const t = this.trade();
    if (!t) return 0;
    const raw = this.field().trim().replace(',', '.');
    const list = t.stage === 'list';
    if (!(list ? /^\d+$/ : /^\d+(?:\.\d{1,2})?$/).test(raw)) return 0;
    const [units, fraction = ''] = raw.split('.');
    const value = list ? Number(raw) : Number(units) * 100 + Number(fraction.padEnd(2, '0'));
    const max = list ? t.holdings[this.actor()]! : this.balance();
    return Number.isSafeInteger(value) && value >= this.minimum() && value <= max ? value : 0;
  });
  protected name(id: string) {
    return this.game().participants.find((p) => p.id === id)?.name ?? 'Учасник';
  }
  protected money(cents: number) {
    return number.format(cents / 100);
  }
  protected lot(t: AuctionView, id: string) {
    return t.quantity ?? 1020 - t.holdings[id]!;
  }
  protected send(decision: AuctionIntent['decision']) {
    const t = this.trade();
    if (!t || this.locked() || !t.waiting.includes(this.actor())) return;
    const base = { type: 'auction', stepId: t.stepId } as const;
    if (decision === 'draw' || decision === 'pass') this.action.emit({ ...base, decision });
    else if (this.value())
      this.action.emit(
        decision === 'list'
          ? { ...base, decision, quantity: this.value() }
          : { ...base, decision, amountCents: this.value() },
      );
  }
}
