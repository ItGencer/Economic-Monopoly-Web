import { Component, computed, input, output, signal, effect, linkedSignal } from '@angular/core';
import type {
  GameSnapshot,
  RoomIntent,
  Participant,
  TurnIntent,
} from '../../../contracts/game-sync';
import { Auction } from './auction';
import { Board } from './board/board';
import { tracks } from './board/board-data';

@Component({
  selector: 'emw-room',
  imports: [Board, Auction],
  templateUrl: './room.html',
  styleUrls: ['./room.scss', './turn.scss'],
})
export class Room {
  readonly game = input.required<GameSnapshot>();
  readonly offset = input(0);
  protected readonly requested = signal<{
    row: Participant;
    reason: 'absence' | 'inactivity';
    version: number;
  } | null>(null);
  private readonly local = signal(Date.now());
  protected readonly now = computed(() => this.local() + this.offset());
  protected readonly remaining = computed(() => {
    const session = this.game().session;
    if (!session || session.remainingMs === null) return null;
    const elapsed =
      session.runningSince === null ? 0 : Math.max(0, this.now() - session.runningSince);
    return Math.max(0, Math.ceil((session.remainingMs - elapsed) / 1000));
  });
  constructor() {
    effect((cleanup) => {
      if (!this.game().session) return;
      this.local.set(Date.now());
      const timer = setInterval(() => this.local.set(Date.now()), 1000);
      cleanup(() => clearInterval(timer));
    });
  }
  protected duration(since: number) {
    const seconds = Math.max(0, Math.floor((this.now() - since) / 1000));
    return (
      Math.floor(seconds / 3600) +
      ' год ' +
      (Math.floor(seconds / 60) % 60) +
      ' хв ' +
      (seconds % 60) +
      ' с'
    );
  }
  protected eligible(row: Participant) {
    if (row.bot || row.owner || row.ready) return false;
    return row.online
      ? this.game().session?.inactiveId === row.id
      : !!row.absence && row.absence.eligibleAt <= this.now();
  }
  protected confirmLoss() {
    const request = this.requested();
    if (!request) this.action.emit({ type: 'surrender', confirmed: true });
    else if (request.version === this.game().version && this.eligible(request.row)) {
      this.action.emit({
        type: 'award-loss',
        confirmed: true,
        targetId: request.row.id,
        reason: request.reason,
      });
    }
  }
  readonly disabled = input.required<boolean>();
  readonly action = output<RoomIntent>();
  protected readonly quantity = linkedSignal({
    // E05. Оновлення активності змінює версію знімка, але не крок вибору кількості.
    source: computed(() => this.game().turn?.allowed[0]?.intent.stepId),
    computation: () => '',
  });
  protected readonly amount = computed(() => {
    const market = this.game().turn?.market;
    const value = this.quantity();
    if (!market || market.kind === 'tender' || !/^\d+$/.test(value)) return 0;
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 1 && n <= market.limit ? n : 0;
  });
  protected needsQuantity(intent: TurnIntent) {
    return (
      intent.type === 'choose-option' &&
      (intent.optionId === 'buy-shares' || intent.optionId === 'sell-stock')
    );
  }
  protected choose(intent: TurnIntent) {
    if (intent.type === 'choose-option' && this.needsQuantity(intent)) {
      if (this.amount()) this.action.emit({ ...intent, quantity: this.amount() });
    } else this.action.emit(intent);
  }
  protected participantName(id: string) {
    return this.game().participants.find((p) => p.id === id)?.name ?? 'Учасник';
  }
  protected missing(count: number) {
    return Math.max(0, 1020 - count);
  }
  protected readonly actions = computed(
    () => this.game().turn?.allowed.filter((a) => a.intent.type !== 'set-stake') ?? [],
  );
  protected readonly stakes = computed(
    () =>
      this.game().turn?.allowed.flatMap(({ label, intent }) =>
        intent.type === 'set-stake' ? [{ label, intent }] : [],
      ) ?? [],
  );
  protected setStake(select: HTMLSelectElement) {
    const option = this.stakes().find((a) => a.intent.stake === Number(select.value));
    // E05. Якщо версія застаріла, показуємо останню підтверджену суму.
    select.value = String(this.game().turn?.casinoStake);
    if (option && !this.disabled() && this.remaining() !== 0) this.action.emit(option.intent);
  }
  protected signed(value: number) {
    return value > 0 ? '+' + value : value < 0 ? '−' + Math.abs(value) : '0';
  }
  protected format(value: number) {
    return value.toLocaleString('uk-UA', { maximumFractionDigits: 2 });
  }
  protected readonly currentPlayer = computed(() =>
    this.game().participants.find((p) => p.id === this.game().session?.currentId),
  );
  protected readonly landing = computed(() => {
    const movement = this.game().turn?.movement;
    if (!movement) return null;
    const { circle, path } = movement;
    return tracks[circle][path[path.length - 1]! - 1];
  });
  protected readonly skipped = computed(() => {
    const { participants, turn } = this.game();
    return turn?.skipped
      ?.map((id) => participants.find((p) => p.id === id)?.name)
      .filter(Boolean)
      .join(', ');
  });
  protected readonly pips = [
    [],
    [4],
    [0, 8],
    [0, 4, 8],
    [0, 2, 6, 8],
    [0, 2, 4, 6, 8],
    [0, 2, 3, 5, 6, 8],
  ];
  protected readonly phases = {
    'before-roll': 'До кидка',
    movement: 'Рух',
    cell: 'Дія клітинки',
    offer: 'Вибір дії',
    'client-roll': 'Розрахунок із клієнтом',
    'director-roll': 'Кидок банку',
    d20: 'Жеребкування акціонерів',
    auction: 'Торги',
    result: 'Підтвердження результату',
    skip: 'Пропуск ходу',
  };
  protected readonly duplicateNames = computed(() => {
    const names = this.game().participants.map((row) => row.name);
    return new Set(names.filter((name, i) => names.indexOf(name) !== i));
  });
  protected readonly owner = computed(() =>
    this.game().participants.some((p) => p.id === this.game().participantId && p.owner),
  );
  protected readonly canManage = computed(() => this.owner() && this.game().status === 'waiting');
  protected readonly people = computed(() => this.game().participants.filter((p) => !p.bot));
  protected readonly ready = computed(() => this.people().filter((p) => p.ready).length);
  protected readonly rows = computed(() => {
    const { opening, participants } = this.game();
    if (!opening) return participants;
    return [...participants].sort(
      (a, b) => opening.order.indexOf(a.id) - opening.order.indexOf(b.id),
    );
  });
}
