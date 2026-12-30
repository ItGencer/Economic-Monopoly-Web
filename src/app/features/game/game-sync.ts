import { signal } from '@angular/core';
import { io, type Socket } from 'socket.io-client';
import type {
  GameEvents,
  GameRequests,
  GameSnapshot,
  ReadyAction,
} from '../../../contracts/game-sync';

type Connection = Socket<GameEvents, GameRequests>;
type Status = 'idle' | 'loading' | 'connected' | 'offline' | 'denied' | 'failed';

export class GameSync {
  readonly status = signal<Status>('idle');
  readonly snapshot = signal<GameSnapshot | null>(null);
  readonly saving = signal(false);
  readonly notice = signal('');
  readonly storageWarning = signal(false);
  private socket: Connection | undefined;
  private generation = 0;
  private pending: ReadyAction | undefined;

  open(session: string | null) {
    this.close();
    if (!session) return;
    this.status.set('loading');
    const socket: Connection = io({ auth: { session }, forceNew: true, transports: ['websocket'] });
    this.socket = socket;
    socket.on('connect', () => this.refresh());
    socket.on('resync', () => this.refresh());
    socket.on('denied', () => this.deny());
    socket.on('connect_error', (error) => {
      if (error.message === 'denied') this.deny();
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
    this.pending = undefined;
    this.status.set('idle');
    this.snapshot.set(null);
    this.saving.set(false);
    this.notice.set('');
    this.storageWarning.set(false);
  }

  private deny() {
    this.close();
    this.status.set('denied');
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
      else if (reply.status === 'denied') this.deny();
      else this.status.set('failed');
    } catch {
      if (this.generation === generation) this.status.set('failed');
    }
  }

  async setReady(ready: boolean) {
    const socket = this.socket;
    const current = this.snapshot();
    if (!socket?.connected || this.status() !== 'connected' || this.saving() || !current?.waiting)
      return;
    const generation = this.generation;
    const { gameId, version, waiting } = current;
    // E05. До підтвердження повтор того самого наміру зберігає actionId.
    if (!this.pending || this.pending.ready !== ready) {
      this.pending = {
        type: 'set-ready',
        gameId,
        expectedVersion: version,
        actionId: crypto.randomUUID(),
        waitingId: waiting.id,
        ready,
      };
    }
    this.saving.set(true);
    this.notice.set('');
    try {
      const reply = await socket.timeout(8000).emitWithAck('action', this.pending);
      if (this.generation !== generation) return;
      this.saving.set(false);
      if (reply.status === 'denied') return this.deny();
      if (reply.status === 'stale') {
        this.notice.set('Стан партії змінився. Перевірте свою готовність.');
        this.confirm(reply.snapshot);
        return;
      }
      if (reply.status === 'invalid' || reply.status === 'error') {
        this.notice.set('Не вдалося підтвердити дію. Перевірте свою готовність.');
      }
      // Квитанція повтору може бути старішою за поточний стан.
      if ('version' in reply && reply.version <= (this.snapshot()?.version ?? -1)) return;
    } catch {
      if (this.generation !== generation) return;
      this.notice.set('Відповідь не отримано. Перевірте свою готовність.');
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
      (this.pending.expectedVersion !== next.version || this.pending.waitingId !== next.waiting?.id)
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
