import type { Server as HttpServer } from 'node:http';
import type { Pool } from 'pg';
import { Server, type Socket } from 'socket.io';
import type {
  GameEvents,
  GameRequests,
  GameSnapshot,
  ReadyAction,
  SyncReply,
} from '../src/contracts/game-sync.ts';
import { membership } from './access.mts';
import { applyAction } from './db/actions.mts';

interface Identity {
  gameId: string;
  participantId: string;
  session: string;
}
type Player = Socket<GameRequests, GameEvents, never, Identity>;
type Member = NonNullable<Awaited<ReturnType<typeof membership>>>;

function samePlayer(player: Player, member: Member | null): member is Member {
  return (
    member?.gameId === player.data.gameId && member.participantId === player.data.participantId
  );
}

async function snapshot(pool: Pool, player: Player): Promise<GameSnapshot | null> {
  const member = await membership(pool, player.request.headers.cookie, player.data.session);
  if (!samePlayer(player, member) || member.version === null || !member.savedAt) return null;
  const { gameId, participantId, version, status, savedAt, waitingId } = member;
  return {
    gameId,
    participantId,
    version,
    status,
    savedAt: savedAt.toISOString(),
    // E05 / S06. Після перепідключення старий запис Ready не діє.
    waiting:
      status !== 'active' && waitingId
        ? { id: waitingId, ready: member.readyConnection === player.id }
        : null,
  };
}

function valid(action: ReadyAction, player: Player): boolean {
  return (
    !!action &&
    action.type === 'set-ready' &&
    action.gameId === player.data.gameId &&
    typeof action.actionId === 'string' &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(action.actionId) &&
    Number.isSafeInteger(action.expectedVersion) &&
    action.expectedVersion >= 0 &&
    typeof action.waitingId === 'string' &&
    action.waitingId.length > 0 &&
    typeof action.ready === 'boolean'
  );
}

class InvalidAction extends Error {}

async function changeReady(pool: Pool, player: Player, action: ReadyAction): Promise<SyncReply> {
  if (!valid(action, player)) return { status: 'invalid' };
  const { gameId, participantId, session } = player.data;
  const { actionId, expectedVersion, waitingId, ready } = action;
  const outcome = await applyAction(
    pool,
    { gameId, actorId: participantId, actionId, expectedVersion },
    async (state, client) => {
      const game = await client.query(
        "SELECT FROM games WHERE id = $1 AND status IN ('waiting', 'paused') FOR UPDATE",
        [gameId],
      );
      if (!game.rowCount || !player.connected || state['waitingId'] !== waitingId)
        throw new InvalidAction();
      const previous = state['ready'];
      if (
        previous !== undefined &&
        (!previous || typeof previous !== 'object' || Array.isArray(previous))
      )
        throw new InvalidAction();
      // E05. Команда задає бажане значення тільки для поточного учасника.
      const entries = { ...previous };
      if (ready) entries[participantId] = { [waitingId]: player.id };
      else delete entries[participantId];
      return { state: { ...state, ready: entries }, result: { ready, waitingId } };
    },
    async (client) =>
      samePlayer(player, await membership(client, player.request.headers.cookie, session)),
  );
  if (outcome.status === 'unavailable') return { status: 'denied' };
  if (outcome.status === 'stale') {
    const current = await snapshot(pool, player);
    return current ? { status: 'stale', snapshot: current } : { status: 'denied' };
  }
  // Не передаємо в мережу довільний результат із журналу інших типів дій.
  const result = outcome.result;
  if (typeof result['ready'] !== 'boolean' || typeof result['waitingId'] !== 'string')
    return { status: 'invalid' };
  return {
    status: outcome.status,
    version: outcome.version,
    result: { ready: result['ready'], waitingId: result['waitingId'] },
  };
}

export function attachGameSync(http: HttpServer, database: () => Pool) {
  const io = new Server<GameRequests, GameEvents, never, Identity>(http, {
    serveClient: false,
    destroyUpgrade: false,
    maxHttpBufferSize: 16384,
    allowRequest(req, accept) {
      const { origin, host } = req.headers;
      accept(null, !origin || origin === 'https://' + host || origin === 'http://' + host);
    },
  });
  io.use(async (player, next) => {
    const session: unknown = player.handshake.auth?.['session'];
    if (typeof session !== 'string' || !player.request.headers.cookie)
      return next(new Error('denied'));
    try {
      const member = await membership(database(), player.request.headers.cookie, session);
      if (!member || member.version === null) return next(new Error('denied'));
      player.data = { session, gameId: member.gameId, participantId: member.participantId };
      next();
    } catch {
      next(new Error('unavailable'));
    }
  });

  async function publish(room: string) {
    // E05. Після COMMIT заново перевіряємо права кожного адресата перед відправленням.
    for (const id of io.sockets.adapter.rooms.get(room) ?? []) {
      const recipient = io.sockets.sockets.get(id);
      if (!recipient) continue;
      try {
        const current = await snapshot(database(), recipient);
        if (current) recipient.emit('update', current);
        else {
          recipient.emit('denied');
          recipient.disconnect(true);
        }
      } catch {
        recipient.emit('resync');
      }
    }
  }

  io.on('connection', (player) => {
    const room = 'game:' + player.data.gameId;
    // F03. Перевірка й резервування синхронні в єдиному процесі E05.
    // Місце звільнить сам Socket.IO після підтвердженого розриву.
    const control = room + ':participant:' + player.data.participantId;
    if (io.sockets.adapter.rooms.has(control)) {
      player.emit('denied');
      player.disconnect(true);
      return;
    }
    void player.join(control);
    void player.join(room);
    let visited = false;
    player.on('sync', async (reply) => {
      if (typeof reply !== 'function') return;
      try {
        const current = await snapshot(database(), player);
        if (current && !visited && player.connected) {
          await database().query(
            'UPDATE game_participants SET last_visited_at=clock_timestamp() WHERE game_id=$1 AND id=$2',
            [current.gameId, current.participantId],
          );
          visited = true;
        }
        reply(current ? { status: 'snapshot', snapshot: current } : { status: 'denied' });
      } catch {
        reply({ status: 'error' });
      }
    });
    player.on('action', async (action, reply) => {
      if (typeof reply !== 'function') return;
      try {
        const outcome = await changeReady(database(), player, action);
        reply(outcome);
        if (outcome.status === 'applied') void publish(room);
      } catch (error) {
        reply({ status: error instanceof InvalidAction ? 'invalid' : 'error' });
      }
    });
  });
  return Object.assign(io, { publishGame: (id: string) => publish('game:' + id) });
}
