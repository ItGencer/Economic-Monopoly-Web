import type { Server as HttpServer } from 'node:http';
import type { Pool } from 'pg';
import { Server, type Socket } from 'socket.io';
import type {
  GameEvents,
  GameRequests,
  GameSnapshot,
  Participant,
  RoomAction,
  SyncReply,
} from '../src/contracts/game-sync.ts';
import { membership } from './access.mts';
import { applyAction } from './db/actions.mts';
import { changeRoom, companies, InvalidAction, validAction } from './room.mts';
import { sessionEvent, turnTimed } from './session.mts';
import { projectTurn } from './turn.mts';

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

// E02 / F12. Пакети видно власнику й під час спостереження. Продаж доступний
// лише до кидка, а службова ознака пропуску залишається на сервері.
function panel(member: Member): GameSnapshot['stats'] {
  if (!member.stats || member.status !== 'active') return;
  const { skipTurn, shares, tenders, ...stats } = member.stats;
  const owned = companies
    .map((name) => [name, shares?.[name] ?? 0] as const)
    .filter(([, count]) => count > 0);
  return {
    ...stats,
    ...(member.bank &&
      Object.values(member.bank).some((c) => c.directorId === member.participantId) && {
        directorships: Object.keys(member.bank).filter(
          (name) => member.bank![name]!.directorId === member.participantId,
        ),
        directorCards: Object.entries(member.bank).flatMap(([company, office]) =>
          office.directorId === member.participantId && office.index !== null
            ? [{ company, index: office.index }]
            : [],
        ),
      }),
    shares: Object.fromEntries(owned),
    tenders: tenders ?? [],
    canSellShares:
      member.participantId === member.turn.currentId &&
      member.turn.phase === 'before-roll' &&
      !skipTurn &&
      owned.length > 0,
  };
}

async function snapshot(pool: Pool, player: Player): Promise<GameSnapshot | null> {
  const member = await membership(pool, player.request.headers.cookie, player.data.session);
  if (!samePlayer(player, member) || member.version === null || !member.savedAt) return null;
  const { gameId, participantId, version, status, savedAt, waitingId } = member;
  const owner = member.roster.find((row) => row.owner)!;
  const { clock } = member;
  const { currentId, phase } = member.turn;
  const turn = projectTurn(status, member.turn, participantId);
  const stats = panel(member);
  const participants = member.roster.map(
    ({ id, name, owner: isOwner, bot, connection, position }): Participant => {
      const link = online(player, bot ? owner.id : id);
      const ready = !!waitingId && !!link && link === (bot ? owner.connection : connection);
      const row: Participant = { id, name, owner: isOwner, bot, online: !!link, ready };
      if (position) row.position = position;
      if (!bot && !isOwner && participantId === owner.id && clock && status === 'paused') {
        if (clock.offline[id]) row.absence = clock.offline[id];
        const assets = member.assets?.[id];
        if (assets && (row.absence || clock.inactiveId === id)) {
          row.assets = [
            'Баланс ' + (assets.balanceCents / 100).toFixed(2),
            'Товарний запас ' + assets.stock,
            ...Object.entries(assets.shares)
              .filter(([, n]) => n > 0)
              .map(([company, n]) => 'Акції «' + company + '» × ' + n),
            ...assets.tenders.map((name) => 'Тендер ' + name),
            ...Object.entries(member.bank ?? {})
              .filter(([, company]) => company.directorId === id)
              .map(([name]) => 'Картка директора «' + name + '»'),
            ...assets.positions.map((name) => 'Посада ' + name),
          ];
        }
      }
      return row;
    },
  );
  const opening = member.opening;
  const timed = turnTimed(
    phase,
    participants.some((p) => p.id === currentId && !p.bot),
  );
  return {
    gameId,
    participantId,
    version,
    status,
    savedAt: savedAt.toISOString(),
    participants,
    ...(status === 'active' &&
      member.bank && {
        freeShares: Object.fromEntries(
          Object.entries(member.bank).map(([name, c]) => [name, c.freeShares]),
        ),
        tenderOwners: member.tenderOwners ?? {},
        ...(member.turn.tenderPayment?.owner === participantId && {
          tenderReceipt: member.turn.tenderPayment.receipt,
        }),
      }),
    ...(stats && { stats }),
    ...(turn && currentId && { turn }),
    ...(clock && {
      session: {
        round: member.turn.round ?? 1,
        currentId,
        reason: clock.reason,
        inactiveId: clock.inactiveId,
        remainingMs: timed ? clock.remainingMs : null,
        runningSince: clock.since,
        idleMs: clock.idle[currentId] ?? 0,
      },
    }),
    opening: opening
      ? { order: opening.order, rolls: opening.rolls, currentId: opening.currentId }
      : null,
    waiting:
      status !== 'active' && waitingId
        ? {
            id: waitingId,
            ready: participants.some((row) => row.id === participantId && row.ready),
          }
        : null,
  };
}

// F03 / F04. Старий запис Ready прив’язаний до попереднього з’єднання і вже не діє.
function online(player: Player, id: string): string | undefined {
  const room = 'game:' + player.data.gameId + ':participant:' + id;
  return player.nsp.adapter.rooms.get(room)?.values().next().value;
}

async function act(
  pool: Pool,
  player: Player,
  action: RoomAction,
  now: number,
): Promise<SyncReply> {
  const { gameId, participantId, session } = player.data;
  if (!validAction(action, gameId)) return { status: 'invalid' };
  const { actionId, expectedVersion } = action;
  const outcome = await applyAction(
    pool,
    { gameId, actorId: participantId, actionId, expectedVersion },
    (state, client) =>
      changeRoom(
        client,
        state,
        action,
        participantId,
        (id) => (player.connected ? online(player, id) : undefined),
        now,
      ),
    async (client) =>
      samePlayer(player, await membership(client, player.request.headers.cookie, session)),
  );
  if (outcome.status === 'closed') return { status: 'closed' };
  if (outcome.status === 'unavailable') return { status: 'denied' };
  if (outcome.status === 'stale') {
    const current = await snapshot(pool, player);
    return current ? { status: 'stale', snapshot: current } : { status: 'denied' };
  }
  const { result, version, status } = outcome;
  const { waitingId, ready, change } = result;
  const stepId = result['stepId'];
  if (
    (change === 'auction' ||
      change === 'roll' ||
      change === 'sell-shares' ||
      change === 'set-stake' ||
      change === 'choose-option' ||
      change === 'confirm-result') &&
    typeof stepId === 'string'
  )
    return { status, version, result: { change, stepId } };
  if (typeof waitingId !== 'string') return { status: 'invalid' };
  if (typeof ready === 'boolean') return { status, version, result: { waitingId, ready } };
  if (
    change === 'add-bot' ||
    change === 'remove' ||
    change === 'leave' ||
    change === 'surrender' ||
    change === 'cancel-game' ||
    change === 'award-loss'
  )
    return { status, version, result: { waitingId, change } };
  return { status: 'invalid' };
}

export function attachGameSync(
  http: HttpServer,
  database: () => Pool,
  now = Date.now,
  autoBots = true,
) {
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

  async function lostAccess(player: Player) {
    const { gameId, participantId } = player.data;
    const result = await database().query(
      'SELECT 1 FROM game_results WHERE game_id=$1 AND participant_id=$2',
      [gameId, participantId],
    );
    return result.rowCount ? ('result' as const) : ('denied' as const);
  }
  // F06. У межах процесу розрив передує наступному входу навіть під час очікування БД.
  const jobs = new Map<string, Promise<void>>();
  function queue<T>(id: string, work: () => Promise<T>) {
    const result = (jobs.get(id) ?? Promise.resolve()).then(work);
    const tail = result.then(
      () => {},
      () => {},
    );
    jobs.set(id, tail);
    void tail.then(() => {
      if (jobs.get(id) === tail) jobs.delete(id);
    });
    return result;
  }
  const timers = new Map<string, NodeJS.Timeout>();
  function schedule(snapshot: GameSnapshot) {
    const { gameId, session } = snapshot;
    clearTimeout(timers.get(gameId));
    timers.delete(gameId);
    if (!session || session.runningSince === null || snapshot.status !== 'active') return;
    const bot = snapshot.participants.some((p) => p.id === session.currentId && p.bot);
    const trade = snapshot.turn?.auction;
    // E07.10. Віддаємо чергу іншим подіям після кожного запису.
    // Для бота немає окремого часу очікування чи людського таймера.
    const phase = snapshot.turn?.phase;
    const botAction = trade
      ? trade.waiting.some((id) => snapshot.participants.some((p) => p.id === id && p.bot))
      : bot && (phase === 'before-roll' || phase === 'offer' || phase === 'result');
    if (botAction && !autoBots) return;
    const delay = botAction
      ? 0
      : trade
        ? trade.remainingMs
        : phase === 'client-roll' || phase === 'director-roll'
          ? 500
          : session.remainingMs;
    if (delay === null) return;
    const deadline = session.runningSince + delay;
    function run() {
      const left = deadline - now();
      if (left > 0) {
        timers.set(gameId, setTimeout(run, left).unref());
        return;
      }
      timers.delete(gameId);
      void tick(gameId).catch(() => {
        timers.set(gameId, setTimeout(run, 1000).unref());
      });
    }
    timers.set(gameId, setTimeout(run, Math.max(1, deadline - now())).unref());
  }
  http.on('close', () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  });
  function tick(id: string) {
    const at = now();
    return queue(id, async () => {
      const room = 'game:' + id;
      const changed = await sessionEvent(database(), id, { type: 'tick' }, at, (pid) =>
        io.sockets.adapter.rooms.has(room + ':participant:' + pid),
      );
      if (changed) await publish(room);
      return changed;
    });
  }
  async function publish(room: string) {
    // E05. Після COMMIT заново перевіряємо права кожного адресата перед відправленням.
    for (const id of io.sockets.adapter.rooms.get(room) ?? []) {
      const recipient = io.sockets.sockets.get(id);
      if (!recipient) continue;
      try {
        const current = await snapshot(database(), recipient);
        if (current) {
          schedule(current);
          recipient.emit('update', current);
        } else {
          recipient.emit(await lostAccess(recipient));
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
    const { gameId, participantId } = player.data;
    player.emit('time', now());
    function observe(type: 'connect' | 'disconnect' | 'activity') {
      const at = now();
      void queue(gameId, async () => {
        if (
          type === 'activity' &&
          !samePlayer(
            player,
            await membership(database(), player.request.headers.cookie, player.data.session),
          )
        )
          return;
        const changed = await sessionEvent(
          database(),
          gameId,
          { type, actor: participantId },
          at,
          (id) => !!online(player, id),
        );
        if (changed) await publish(room);
        else if (type !== 'activity') player.to(room).emit('resync');
      }).catch(() => io.to(room).emit('resync'));
    }
    observe('connect');
    player.on('disconnect', () => observe('disconnect'));
    let lastActivity = -Infinity;
    player.on('activity', () => {
      if (now() - lastActivity < 500) return;
      lastActivity = now();
      observe('activity');
    });
    let visited = false;
    player.on('sync', async (reply) => {
      if (typeof reply !== 'function') return;
      try {
        const current = await queue(gameId, async () => {
          const value = await snapshot(database(), player);
          if (value) schedule(value);
          return value;
        });
        if (current && !visited && player.connected) {
          await database().query(
            'UPDATE game_participants SET last_visited_at=clock_timestamp() WHERE game_id=$1 AND id=$2',
            [current.gameId, current.participantId],
          );
          visited = true;
        }
        reply(
          current
            ? { status: 'snapshot', snapshot: current }
            : { status: await lostAccess(player) },
        );
      } catch {
        reply({ status: 'error' });
      }
    });
    player.on('action', async (action, reply) => {
      if (typeof reply !== 'function') return;
      try {
        const at = now();
        const outcome = await queue(gameId, () => act(database(), player, action, at));
        reply(outcome);
        if (outcome.status === 'closed') {
          io.to(room).emit('closed');
          io.in(room).disconnectSockets(true);
        }
        if (outcome.status === 'applied' && action.type === 'leave') {
          player.emit('closed');
          player.disconnect(true);
        }
        if (outcome.status === 'applied') void queue(gameId, () => publish(room));
      } catch (error) {
        reply({ status: error instanceof InvalidAction ? 'invalid' : 'error' });
      }
    });
  });
  return Object.assign(io, { publishGame: (id: string) => publish('game:' + id), tick });
}
