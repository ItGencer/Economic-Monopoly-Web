import { vi } from 'vitest';
import { io } from 'socket.io-client';
import { GameSync } from './game-sync';
import type { GameSnapshot } from '../../../contracts/game-sync';

vi.mock('socket.io-client', () => ({ io: vi.fn() }));
const initial: GameSnapshot = {
  gameId: 'game-1',
  participantId: 'p1',
  version: 0,
  status: 'waiting',
  savedAt: '2026-12-30T10:00:00Z',
  waiting: { id: 'w1', ready: false },
  participants: [],
  opening: null,
};
function channel() {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const socket = {
    connected: true,
    on: (name: string, listener: (...args: unknown[]) => void) => handlers.set(name, listener),
    timeout: () => socket,
    emitWithAck: vi.fn(),
    removeAllListeners: () => {
      handlers.clear();
      return socket;
    },
    disconnect: vi.fn(),
    emit: (name: string, ...args: unknown[]) => handlers.get(name)?.(...args),
  };
  vi.mocked(io).mockReturnValueOnce(socket as unknown as ReturnType<typeof io>);
  return socket;
}

describe('E05 / F06. Синхронізація партії', () => {
  const sync = new GameSync();
  afterEach(() => {
    sync.close();
    localStorage.clear();
  });

  it('F27. Кидок учасника поза чергою тільки за дозволом поточного етапу', async () => {
    const socket = channel();
    sync.open('008251-olena');
    const snapshot = {
      ...initial,
      status: 'active',
      waiting: null,
      session: { currentId: 'p2' },
      turn: { phase: 'd20', auction: { stepId: 'draw', waiting: ['p1'] } },
    };
    socket.emitWithAck.mockResolvedValueOnce({ status: 'snapshot', snapshot });
    await socket.emit('connect');
    await sync.send({ type: 'auction', decision: 'draw', stepId: 'old' });
    expect(socket.emitWithAck).toHaveBeenCalledTimes(1);
    socket.emitWithAck
      .mockResolvedValueOnce({ status: 'applied', version: 1 })
      .mockResolvedValueOnce({ status: 'snapshot', snapshot: { ...snapshot, version: 1 } });
    await sync.send({ type: 'auction', decision: 'draw', stepId: 'draw' });
    expect(socket.emitWithAck.mock.calls[1]).toEqual([
      'action',
      expect.objectContaining({ stepId: 'draw', decision: 'draw', waitingId: 'active' }),
    ]);
  });

  it('чекає на сервер після розриву й пропуску версії, ігнорує запізнілі події', async () => {
    const socket = channel();
    sync.open('008251-olena');
    socket.emitWithAck.mockResolvedValueOnce({ status: 'snapshot', snapshot: initial });
    await socket.emit('connect');
    socket.emit('update', { ...initial, version: 1 });
    expect(sync.snapshot()?.version).toBe(1);
    socket.emit('update', initial);
    expect(sync.snapshot()?.version).toBe(1);
    socket.emitWithAck.mockResolvedValueOnce({
      status: 'snapshot',
      snapshot: { ...initial, version: 4 },
    });
    socket.emit('update', { ...initial, version: 3 });
    expect(sync.status()).toBe('loading');
    await sync.setReady(true);
    expect(socket.emitWithAck.mock.calls).toEqual([['sync'], ['sync']]);
    expect(sync.snapshot()?.version).toBe(4);
    socket.emit('disconnect');
    await sync.setReady(true);
    expect(sync.status()).toBe('offline');
    expect(socket.emitWithAck).toHaveBeenCalledTimes(2);
    socket.emitWithAck.mockResolvedValueOnce({
      status: 'snapshot',
      snapshot: { ...initial, version: 6 },
    });
    await socket.emit('connect');
    expect(sync.snapshot()?.version).toBe(6);
    expect(sync.status()).toBe('connected');
  });

  it('не вважає локальну копію підтвердженням і відновлює пошкоджені дані', async () => {
    const socket = channel();
    localStorage.setItem('emw.game.game-1', 'broken');
    localStorage.setItem('emw.game.other', 'untouched');
    sync.open('008251-olena');
    expect(sync.snapshot()).toBeNull();
    socket.emitWithAck.mockResolvedValueOnce({ status: 'snapshot', snapshot: initial });
    await socket.emit('connect');
    expect(sync.storageWarning()).toBe(true);
    expect(JSON.parse(localStorage.getItem('emw.game.game-1')!)).toEqual(initial);
    expect(localStorage.getItem('emw.lastGameId')).toBe(initial.gameId);
    expect(localStorage.getItem('emw.game.other')).toBe('untouched');
    socket.emit('denied');
    expect(sync.snapshot()).toBeNull();
    expect(sync.status()).toBe('denied');
  });

  it('зберігає ID повтору після втрати відповіді, приймає актуальну версію на stale', async () => {
    const socket = channel();
    sync.open('008251-olena');
    const reply = { status: 'snapshot', snapshot: initial };
    socket.emitWithAck.mockResolvedValueOnce(reply);
    await socket.emit('connect');
    socket.emitWithAck.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(reply);
    const saving = sync.setReady(true);
    expect(sync.snapshot()?.waiting?.ready).toBe(false);
    await sync.setReady(true);
    await saving;
    socket.emitWithAck.mockResolvedValueOnce({
      status: 'stale',
      snapshot: { ...initial, version: 1 },
    });
    await sync.setReady(true);
    const actions = socket.emitWithAck.mock.calls.filter(([event]) => event === 'action');
    expect(actions.length).toBe(2);
    expect(actions[0]).toEqual(actions[1]);
    expect(actions[0]?.[1]).toMatchObject({
      actionId: expect.any(String),
      gameId: initial.gameId,
      expectedVersion: 0,
      waitingId: 'w1',
      ready: true,
    });
    expect(sync.snapshot()?.version).toBe(1);
    expect(sync.snapshot()?.waiting?.ready).toBe(false);
  });

  it('ігнорує відповідь попередньої партії при переході в іншу', async () => {
    const first = channel();
    sync.open('008251-olena');
    first.emitWithAck.mockResolvedValueOnce({ status: 'snapshot', snapshot: initial });
    const request = first.emit('connect');
    channel();
    sync.open('008252-olena');
    await request;
    expect(first.disconnect).toHaveBeenCalled();
    expect(sync.snapshot()).toBeNull();
    expect(sync.status()).toBe('loading');
  });

  it('очищає лише копію закритої кімнати й останнє посилання на неї', async () => {
    const socket = channel();
    localStorage.setItem('emw.game.other', 'other');
    sync.open('008251-olena');
    socket.emitWithAck.mockResolvedValueOnce({ status: 'snapshot', snapshot: initial });
    await socket.emit('connect');
    socket.emit('closed');
    expect(sync.status()).toBe('closed');
    expect(localStorage.getItem('emw.game.game-1')).toBeNull();
    expect(localStorage.getItem('emw.lastGameId')).toBeNull();
    expect(localStorage.getItem('emw.game.other')).toBe('other');
  });
  it('S02. Дія доступна тільки на своєму кроці, повтор після втрати відповіді має той самий ID', async () => {
    const socket = channel();
    sync.open('008251-olena');
    const intent = { type: 'choose-option', stepId: 'offer-1', optionId: 'take' } as const;
    const active: GameSnapshot = {
      ...initial,
      status: 'active',
      waiting: null,
      session: {
        currentId: 'p1',
        remainingMs: 120000,
        runningSince: 0,
        idleMs: 0,
        reason: null,
        inactiveId: null,
      },
      turn: {
        phase: 'offer',
        bonus: false,
        prompt: 'Оберіть дію',
        allowed: [{ label: 'Прийняти', intent }],
      },
    };
    const reply = { status: 'snapshot', snapshot: active };
    socket.emitWithAck.mockResolvedValueOnce(reply);
    await socket.emit('connect');
    await sync.send({ ...intent, stepId: 'old' });
    await sync.send({ ...intent, optionId: 'unknown' });
    expect(socket.emitWithAck.mock.calls).toEqual([['sync']]);
    socket.emitWithAck.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(reply);
    await sync.send(intent);
    socket.emitWithAck.mockResolvedValueOnce({
      status: 'stale',
      snapshot: { ...active, version: 1, session: { ...active.session, currentId: 'p2' } },
    });
    await sync.send(intent);
    await sync.send(intent);
    socket.emit('update', {
      ...active,
      version: 2,
      status: 'paused',
      waiting: { id: 'pause', ready: false },
    });
    await sync.send(intent);
    const actions = socket.emitWithAck.mock.calls.filter(([event]) => event === 'action');
    expect(actions.length).toBe(2);
    expect(actions[0]).toEqual(actions[1]);
    expect(actions[0]?.[1]).toMatchObject({
      ...intent,
      waitingId: 'active',
      expectedVersion: 0,
      gameId: initial.gameId,
    });
  });
});
