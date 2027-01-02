import { createHash, randomBytes } from 'node:crypto';
import express, { type ErrorRequestHandler, type Request, type Response } from 'express';
import type { Pool, PoolClient } from 'pg';
import type { GameSnapshot, Position, BoardStats } from '../src/contracts/game-sync.ts';
import type { Clock, Session } from './session.mts';
import type { TurnRecord } from './turn.mts';
import type { GuestProfile } from '../src/contracts/profile.ts';
import { enterGame, listGames, parseEntry, resolveEntry } from './game-entry.mts';
import { profileGames } from './history.mts';

const cookie = '__Host-emw-guest';
const lifetimeMs = 30 * 24 * 60 * 60 * 1000;

function digest(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

function sessionToken(header: string | undefined): string | null {
  const value = header
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(cookie + '='));
  const token = value?.slice(cookie.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? token : null;
}

function setSession(res: Response, token: string) {
  res.cookie(cookie, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    path: '/',
    maxAge: lifetimeMs,
  });
}

async function profile(pool: Pool, token: string, res: Response): Promise<GuestProfile | null> {
  // E05. Поновлюємо лише чинну сесію та узгоджуємо строк у браузері з PostgreSQL.
  const { rows } = await pool.query<GuestProfile>(
    `UPDATE guest_sessions s SET expires_at = now() + $2 * interval '1 millisecond'
     FROM profiles p WHERE p.id = s.profile_id AND s.token_hash = $1 AND s.expires_at > now()
     RETURNING p.id, p.nickname`,
    [digest(token), lifetimeMs],
  );
  if (rows[0]) setSession(res, token);
  return rows[0] ?? null;
}

// E05 / F03. Право на незавершену партію визначає сервер за cookie та чинним складом.
export async function membership(
  pool: Pool | PoolClient,
  header: string | undefined,
  session: string,
) {
  const token = sessionToken(header);
  if (!token || !/^[0-9]{6}-.+/.test(session)) return null;
  // E05. Читаємо лише дозволені поля. У внутрішньому знімку можуть бути закриті ставки.
  const { rows } = await pool.query<{
    gameId: string;
    participantId: string;
    status: GameSnapshot['status'];
    version: number | null;
    savedAt: Date | null;
    waitingId: string | null;
    roster: {
      id: string;
      name: string;
      owner: boolean;
      bot: boolean;
      connection: string | null;
      position: Position | null;
    }[];
    stats: (Omit<BoardStats, 'canSellShares'> & { skipTurn: boolean }) | null;
    opening: GameSnapshot['opening'];
    clock: Clock | null;
    turn: TurnRecord;
    assets: Session['players'] | null;
    bank: Session['bank'] | null;
    tenderOwners: Record<string, string> | null;
  }>(
    `SELECT g.id AS "gameId", p.id AS "participantId", g.status,
            v.version, v.updated_at AS "savedAt",
            CASE WHEN jsonb_typeof(v.state->'waitingId') = 'string'
              THEN v.state->>'waitingId' END AS "waitingId",
            v.state->'opening' AS opening,
            v.state->'clock' AS clock,
            CASE WHEN g.status='active' AND own.player IS NOT NULL THEN jsonb_build_object(
              'balanceCents',own.player->'balanceCents','debtCents',own.player->'debtCents',
              'image',own.player->'image','stock',own.player->'stock',
              'successfulDeals',own.player->'successfulDeals','hasReachedOuter',own.player->'hasReachedOuter',
              'shares',own.player->'shares','tenders',own.player->'tenders','skipTurn',own.player->'skipTurn'
            ) END AS stats,
            jsonb_build_object('currentId',v.state->'currentId','phase',v.state->'phase',
              'rollId',v.state->'rollId','round',v.state->'round','movement',v.state->'movement',
              'luckyBonus',v.state->'luckyBonus','skipped',v.state->'skipped',
              'actorCircle',own.player->'circle','skipTurn',own.player->'skipTurn',
              'bonusTurn',v.state->'bonusTurn','extraTurn',v.state->'extraTurn',
              'shareDraw',v.state->'shareDraw','tenderPayment',v.state->'tenderPayment',
              'trade',v.state->'trade','auctions',v.state->'auctions',
              'winnerId',v.state->'winnerId',
              'sale',CASE WHEN v.state->>'currentId'=p.id::text THEN v.state->'sale' END,
              'clientRoll',CASE WHEN v.state->>'currentId'=p.id::text THEN v.state->'clientRoll' END,
              'pending',CASE WHEN g.status='active' AND v.state->>'currentId'=p.id::text THEN v.state->'pending' END,
              'cellResult',CASE WHEN g.status='active' AND v.state->>'currentId'=p.id::text THEN v.state->'cellResult' END) AS turn,
            CASE WHEN g.status='paused' AND g.owner_id=p.profile_id THEN v.state->'players' END AS assets,
            CASE WHEN g.status='active' OR (g.status='paused' AND g.owner_id=p.profile_id) THEN v.state->'bank' END AS bank,
            CASE WHEN g.status='active' THEN
              (SELECT jsonb_object_agg(t.name,holder.key) FROM jsonb_each(v.state->'players') holder
               CROSS JOIN LATERAL jsonb_array_elements_text(holder.value->'tenders') AS t(name))
            END AS "tenderOwners",
            (SELECT jsonb_agg(jsonb_build_object(
               'id',m.id,'name',coalesce(n.nickname,m.bot_name),
               'owner',m.profile_id IS NOT DISTINCT FROM g.owner_id,
               'bot',m.profile_id IS NULL,
               'position',CASE WHEN v.state->'players'->m.id::text IS NOT NULL THEN jsonb_build_object(
                 'circle',v.state->'players'->m.id::text->'circle','cell',v.state->'players'->m.id::text->'cell','seat',m.seat
               ) END,
               'connection',v.state->'ready'->m.id::text->>(v.state->>'waitingId')
             ) ORDER BY m.seat)
             FROM game_participants m LEFT JOIN profiles n ON n.id=m.profile_id
             WHERE m.game_id=g.id AND m.eliminated_at IS NULL
               AND NOT EXISTS(SELECT FROM game_results r WHERE r.game_id=g.id AND r.participant_id=m.id)
            ) AS roster
     FROM guest_sessions s
     JOIN game_participants p ON p.profile_id = s.profile_id
     JOIN games g ON g.id = p.game_id
     LEFT JOIN game_versions v ON v.game_id = g.id
     CROSS JOIN LATERAL (SELECT v.state->'players'->p.id::text AS player) own
     WHERE s.token_hash = $1 AND s.expires_at > clock_timestamp()
       AND g.code = $2 AND g.creator_slug = $3
       AND g.status IN ('waiting', 'active', 'paused') AND p.eliminated_at IS NULL
       AND NOT EXISTS (SELECT FROM game_results r WHERE r.game_id = g.id AND r.participant_id = p.id)`,
    [digest(token), session.slice(0, 6), session.slice(7)],
  );
  return rows[0] ?? null;
}

export function accessApi(database: () => Pool, publish?: (gameId: string) => void) {
  const api = express.Router();
  api.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
    next();
  });

  api.get('/profile', async (req, res) => {
    const token = sessionToken(req.headers.cookie);
    res.json(token ? await profile(database(), token, res) : null);
  });

  async function save(req: Request, res: Response) {
    const site = req.get('Sec-Fetch-Site');
    if (
      (site && site !== 'same-origin') ||
      req.get('X-EMW-Profile') !== '1' ||
      !req.is('application/json')
    ) {
      res.sendStatus(403);
      return;
    }
    const body: unknown = req.body;
    const nickname =
      body && typeof body === 'object' && 'nickname' in body && typeof body.nickname === 'string'
        ? body.nickname.trim()
        : '';
    if (!nickname || /[\u0000-\u001f\u007f]/.test(nickname)) {
      res.sendStatus(400);
      return;
    }

    const current = sessionToken(req.headers.cookie);
    const pool = database();
    if (req.method === 'PATCH') {
      // E06. Не змінюємо creator_slug і не приймаємо ID профілю від клієнта.
      const { rows } = await pool.query<GuestProfile>(
        `UPDATE profiles p SET nickname = $2 FROM guest_sessions s
         WHERE p.id = s.profile_id AND s.token_hash = $1 AND s.expires_at > now()
         RETURNING p.id, p.nickname`,
        [current ? digest(current) : null, nickname],
      );
      if (rows[0]) res.json(rows[0]);
      else res.sendStatus(401);
      return;
    }

    if (current && (await profile(pool, current, res))) {
      res.sendStatus(409);
      return;
    }
    // E05. Один SQL-запит створює профіль і сесію атомарно. Токен залишається в cookie.
    const token = randomBytes(32).toString('hex');
    const { rows } = await pool.query<GuestProfile>(
      `WITH guest AS (INSERT INTO profiles (nickname) VALUES ($1) RETURNING id, nickname),
            session AS (INSERT INTO guest_sessions (token_hash, profile_id, expires_at)
                        SELECT $2, id, now() + $3 * interval '1 millisecond' FROM guest)
       SELECT id, nickname FROM guest`,
      [nickname, digest(token), lifetimeMs],
    );
    setSession(res, token);
    res.status(201).json(rows[0]);
  }

  const json = express.json({ limit: '16kb' });
  api.post('/profile', json, save);
  api.patch('/profile', json, save);
  async function identity(req: Request) {
    const token = sessionToken(req.headers.cookie);
    if (!token) return null;
    const { rows } = await database().query<{ profile_id: string }>(
      'SELECT profile_id FROM guest_sessions WHERE token_hash=$1 AND expires_at>now()',
      [digest(token)],
    );
    return rows[0]?.profile_id ?? null;
  }
  api.get('/profile/games', async (req, res) => {
    const id = await identity(req);
    if (!id) res.sendStatus(401);
    else res.json(await profileGames(database(), id));
  });
  api.get('/games', async (req, res) => {
    const profile = await identity(req);
    res.json(profile ? await listGames(database(), profile) : []);
  });
  api.get(['/games/latest', '/games/:session/entry'], async (req, res) => {
    const profile = await identity(req);
    const session = req.params['session'];
    const entry =
      profile &&
      (await resolveEntry(database(), profile, typeof session === 'string' ? session : undefined));
    if (!entry) res.sendStatus(404);
    else res.json(entry);
  });
  api.post('/games', json, async (req, res) => {
    const site = req.get('Sec-Fetch-Site');
    if (
      (site && site !== 'same-origin') ||
      req.get('X-EMW-Game') !== '1' ||
      !req.is('application/json')
    ) {
      res.sendStatus(403);
      return;
    }
    const intent = parseEntry(req.body);
    if (!intent) {
      res.sendStatus(400);
      return;
    }
    const profile = await identity(req);
    if (!profile) {
      res.sendStatus(401);
      return;
    }
    const { changedGame, ...reply } = await enterGame(database(), profile, intent);
    if (changedGame) publish?.(changedGame);
    res.json(reply);
  });
  api.get('/games/:session/membership', async (req, res) => {
    const allowed =
      req.headers.cookie && (await membership(database(), req.headers.cookie, req.params.session));
    res.sendStatus(allowed ? 204 : 404);
  });

  const fail: ErrorRequestHandler = (error, _req, res, _next) => {
    // Дані запиту та відомості про підключення до БД залишаються на сервері.
    res.sendStatus(error.status === 413 ? 413 : error.status === 400 ? 400 : 503);
  };
  api.use(fail);
  return api;
}
