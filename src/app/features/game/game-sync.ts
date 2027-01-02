import { signal } from '@angular/core';
import { io, type Socket } from 'socket.io-client';
import type {
  AuctionIntent,
  GameEvents,
  GameRequests,
  GameSnapshot,
  RoomAction,
  RoomIntent,
  TurnIntent,
} from '../../../contracts/game-sync';

type Connection = Socket<GameEvents, GameRequests>;
function sameStep(
  action: RoomIntent,
  intent: TurnIntent | AuctionIntent,
  checkingPermission = false,
) {
  if (intent.type === 'auction')
    return (
      action.type === 'auction' &&
      action.stepId === intent.stepId &&
      action.decision === intent.decision &&
      (intent.decision !== 'list' ||
        (action.decision === 'list' && action.quantity === intent.quantity)) &&
      (intent.decision !== 'bid' ||
        (action.decision === 'bid' && action.amountCents === intent.amountCents))
    );
  return (
    'stepId' in action &&
    action.stepId === intent.stepId &&
    (intent.type !== 'sell-shares' ||
      (action.type === 'sell-shares' &&
        action.company === intent.company &&
        action.quantity === intent.quantity)) &&
    (intent.type !== 'set-stake' ||
      (action.type === 'set-stake' && action.stake === intent.stake)) &&
    (intent.type !== 'choose-option'
      ? action.type === intent.type
      : action.type === 'choose-option' &&
        intent.optionId === action.optionId &&
        (checkingPermission || action.quantity === intent.quantity))
  );
}
type Status =
  'idle' | 'loading' | 'connected' | 'offline' | 'denied' | 'failed' | 'closed' | 'result';

export class GameSync {
  readonly status = signal<Status>('idle');
  readonly snapshot = signal<GameSnapshot | null>(null);
  readonly saving = signal(false);
  readonly offset = signal(0);
  private lastActivity = -Infinity;
  readonly notice = signal('');
  readonly storageWarning = signal(false);
  private socket: Connection | undefined;
  private generation = 0;
  private pending: RoomAction | undefined;

  open(session: string | null) {
    this.close();
    if (!session) return;
    this.status.set('loading');
    const socket: Connection = io({ auth: { session }, forceNew: true, transports: ['websocket'] });
    this.socket = socket;
    socket.on('time', (now) => this.offset.set(now - Date.now()));
    socket.on('result', () => this.deny('result'));
    socket.on('connect', () => this.refresh());
    socket.on('resync', () => this.refresh());
    socket.on('denied', () => this.deny());
    socket.on('closed', () => this.deny('closed'));
    socket.on('connect_error', (error) => {
      if (error.message === 'denied') this.deny(this.snapshot() ? 'result' : 'denied');
      else this.status.set(socket.active ? 'offline' : 'failed');
    });
    socket.on('disconnect', () => {
      this.generation++;
      this.pending = undefined;
      this.saving.set(false);
      this.status.set('offline');
    });
    socket.on('update', (next) => {
      const current = this.snapshot();
      if (current && next.version <= current.version) return;
      // E05 / F06. Пропуск або подія під час завантаження вимагає нового знімка.
      if (!current || this.status() !== 'connected' || next.version !== current.version + 1) {
        this.refresh();
        return;
      }
      this.confirm(next);
    });
  }

  close() {
    this.generation++;
    this.socket?.removeAllListeners().disconnect();
    this.socket = undefined;
    this.lastActivity = -Infinity;
    this.offset.set(0);
    this.pending = undefined;
    this.status.set('idle');
    this.snapshot.set(null);
    this.saving.set(false);
    this.notice.set('');
    this.storageWarning.set(false);
  }

  activity(event: Event) {
    if (
      this.status() !== 'connected' ||
      this.snapshot()?.status !== 'active' ||
      !this.socket?.connected ||
      // F07. Запит кроку сам фіксує активність. Окрема подія змінила б очікувану версію.
      (event.target instanceof Element &&
        event.target.closest('dialog button.link, [data-turn-action]')) ||
      Date.now() - this.lastActivity < 600
    )
      return;
    this.lastActivity = Date.now();
    this.socket.volatile.emit('activity');
  }

  private deny(reason: 'denied' | 'closed' | 'result' = 'denied') {
    const id = this.snapshot()?.gameId;
    if (id) {
      try {
        localStorage.removeItem('emw.game.' + id);
        if (localStorage.getItem('emw.lastGameId') === id)
          localStorage.removeItem('emw.lastGameId');
      } catch {
        /* E05. Локальне сховище не впливає на вихід. */
      }
    }
    this.close();
    this.status.set(reason);
  }

  async refresh() {
    const socket = this.socket;
    if (!socket) return;
    this.status.set('loading');
    this.saving.set(false);
    const generation = ++this.generation;
    if (!socket.connected) {
      socket.connect();
      return;
    }
    try {
      const reply = await socket.timeout(8000).emitWithAck('sync');
      if (this.generation !== generation) return;
      if (reply.status === 'snapshot') this.confirm(reply.snapshot);
      else if (reply.status === 'result') this.deny('result');
      else if (reply.status === 'denied') this.deny();
      else this.status.set('failed');
    } catch {
      if (this.generation === generation) this.status.set('failed');
    }
  }

  setReady(ready: boolean) {
    return this.send({ type: 'set-ready', ready });
  }

  async send(intent: RoomIntent) {
    const socket = this.socket;
    const current = this.snapshot();
    if (
      !socket?.connected ||
      this.status() !== 'connected' ||
      this.saving() ||
      !current ||
      (!current.waiting &&
        intent.type !== 'surrender' &&
        intent.type !== 'cancel-game' &&
        !('stepId' in intent))
    )
      return;
    if (
      'stepId' in intent &&
      (current.status !== 'active' ||
        (intent.type === 'auction'
          ? current.turn?.auction?.stepId !== intent.stepId ||
            !current.turn.auction.waiting.includes(current.participantId)
          : current.participantId !== current.session?.currentId ||
            !current.turn?.allowed.some(({ intent: allowed }) =>
              intent.type === 'sell-shares'
                ? current.stats?.canSellShares &&
                  allowed.type === 'roll' &&
                  allowed.stepId === intent.stepId
                : sameStep(allowed, intent, true),
            )))
    )
      return;
    const generation = this.generation;
    const { gameId, version, waiting } = current;
    // E05. До підтвердження повтор того самого наміру зберігає actionId.
    if (
      !this.pending ||
      this.pending.type !== intent.type ||
      ('stepId' in intent && !sameStep(this.pending, intent)) ||
      (intent.type === 'award-loss' &&
        this.pending.type === 'award-loss' &&
        (this.pending.targetId !== intent.targetId || this.pending.reason !== intent.reason)) ||
      (intent.type === 'set-ready' &&
        this.pending.type === 'set-ready' &&
        this.pending.ready !== intent.ready) ||
      (intent.type === 'remove' &&
        this.pending.type === 'remove' &&
        this.pending.targetId !== intent.targetId)
    ) {
      this.pending = {
        ...intent,
        gameId,
        expectedVersion: version,
        actionId: crypto.randomUUID(),
        waitingId: waiting?.id ?? 'active',
      };
    }
    this.saving.set(true);
    this.notice.set('');
    try {
      const reply = await socket.timeout(8000).emitWithAck('action', this.pending);
      if (this.generation !== generation) return;
      this.saving.set(false);
      if (
        reply.status === 'result' ||
        (reply.status === 'applied' &&
          (intent.type === 'surrender' || intent.type === 'cancel-game'))
      )
        return this.deny('result');
      if (reply.status === 'closed' || (reply.status === 'applied' && intent.type === 'leave'))
        return this.deny('closed');
      if (reply.status === 'denied') return this.deny();
      if (reply.status === 'stale') {
        this.notice.set('Стан партії змінився. Перевірте дані та повторіть дію за потреби.');
        this.confirm(reply.snapshot);
        return;
      }
      if (reply.status === 'invalid' || reply.status === 'error') {
        this.notice.set('Не вдалося підтвердити дію. Перевірте стан кімнати.');
      }
      // Квитанція повтору може бути старішою за поточний стан.
      if ('version' in reply && reply.version <= (this.snapshot()?.version ?? -1)) return;
    } catch {
      if (this.generation !== generation) return;
      this.notice.set('Відповідь не отримано. Перевірте стан кімнати.');
    }
    await this.refresh();
  }

  private confirm(next: GameSnapshot) {
    const current = this.snapshot();
    if (current && (current.gameId !== next.gameId || current.participantId !== next.participantId))
      return this.deny();
    if (current && current.version > next.version) return;
    if (
      this.pending &&
      (this.pending.expectedVersion !== next.version ||
        this.pending.waitingId !== (next.waiting?.id ?? 'active'))
    )
      this.pending = undefined;
    this.snapshot.set(next);
    this.status.set('connected');
    // E05. Кеш не надає доступу і не відновлює готовність без сервера.
    try {
      const key = 'emw.game.' + next.gameId;
      const previous = localStorage.getItem(key);
      if (previous !== null) {
        try {
          const copy = JSON.parse(previous);
          if (copy.gameId !== next.gameId || !Number.isSafeInteger(copy.version))
            this.storageWarning.set(true);
        } catch {
          this.storageWarning.set(true);
        }
      }
      localStorage.setItem(key, JSON.stringify(next));
      localStorage.setItem('emw.lastGameId', next.gameId);
    } catch {
      this.storageWarning.set(true);
    }
  }
}
