import type { Pool, PoolClient } from 'pg';
import type {
  HistoryGame,
  ProfileGames,
  GameEntry,
  ResultRow,
} from '../src/contracts/game-entry.ts';
import type { Data } from './db/actions.mts';
import type { Session } from './session.mts';

// F09 / F10. Фіксуємо тільки чинних учасників. Вибулі вже мають поразку
// зі знімком активів на момент повернення банку.
export async function archiveGame(
  client: PoolClient,
  gameId: string,
  state: Session,
  ending: 'cancelled' | 'last' | 'director' | 'no-winner',
  winnerId: string | null = null,
): Promise<Data> {
  const { rows } = await client.query<{ id: string; name: string; bot: boolean }>(
    `SELECT m.id,coalesce(p.nickname,m.bot_name) AS name,m.profile_id IS NULL AS bot
     FROM game_participants m LEFT JOIN profiles p ON p.id=m.profile_id WHERE m.game_id=$1`,
    [gameId],
  );
  const names = Object.fromEntries(rows.map((r) => [r.id, r.name]));
  const cancelled = ending === 'cancelled';
  const sole = ending === 'last' ? 'Єдиний учасник, що залишився' : null;
  const score = state.cellResult?.finalScore;
  let reason = cancelled ? 'Партію скасовано творцем' : (sole ?? 'Завершено без переможця');
  if (ending === 'director') {
    const winner = rows.find((r) => r.id === winnerId);
    if (!winner || !score?.won || winner.id !== state.currentId)
      throw new Error('Немає підтвердженої перемоги');
    reason =
      'Генеральний директор — ' +
      winner.name +
      (winner.bot ? ' (Бот)' : '') +
      '. ' +
      score.rolls.map((r) => r.company + ' ' + r.die + ' × ' + r.index).join(' + ') +
      ' = ' +
      score.total +
      '.';
  }
  for (const [id, p] of Object.entries(state.players)) {
    // Кілька ботів без людей завершують гру без переможця і без скасування.
    if (ending === 'no-winner') break;
    const directorCards = Object.entries(state.bank).flatMap(([company, office]) =>
      office.directorId === id ? [{ company, index: office.index }] : [],
    );
    await client.query(
      'INSERT INTO game_results(game_id,participant_id,outcome,reason,assets) VALUES ($1,$2,$3,$4,$5)',
      [
        gameId,
        id,
        cancelled ? 'cancelled' : id === winnerId ? 'win' : 'loss',
        sole,
        { ...p, directorCards },
      ],
    );
  }
  await client.query(
    'UPDATE games SET status=$2,ended_at=clock_timestamp(),owner_id=NULL WHERE id=$1',
    [gameId, cancelled ? 'cancelled' : 'finished'],
  );
  // E05. Замість робочого стану залишається архів без Ready, колоди і закритих ставок.
  return {
    finish: { winnerId, reason, ...(ending === 'director' && score && { finalScore: score }) },
    names,
    ...(ending === 'no-winner' && { unranked: state.players }),
  };
}

export function statistics(games: HistoryGame[]): ProfileGames['stats'] {
  const counts = { win: 0, loss: 0, cancelled: 0 };
  for (const game of games) if (game.outcome && !game.historyOnly) counts[game.outcome]++;
  const played = counts.win + counts.loss;
  return {
    ...counts,
    total: played + counts.cancelled,
    winRate: played ? (100 * counts.win) / played : null,
  };
}

export async function profileGames(pool: Pool, profile: string): Promise<ProfileGames> {
  // E06. Унікальна участь за (game_id, profile_id) дає один рядок на партію.
  // Передача повноважень залишає автора незмінним. У паузі active_ms вже зафіксовано.
  const { rows } = await pool.query<Omit<HistoryGame, 'createdAt'> & { createdAt: Date }>(
    `SELECT g.id,g.code,g.code||'-'||g.creator_slug AS session,g.created_by=$1 AS created,
      g.created_at AS "createdAt",g.status,r.outcome,r.reason,
      (r.outcome IS NOT DISTINCT FROM 'cancelled' AND g.first_turn_at IS NULL) AS "historyOnly",
      (g.active_ms+CASE WHEN g.status='active' AND v.state#>>'{clock,since}' IS NOT NULL
        THEN greatest(0,floor(extract(epoch FROM now())*1000)-(v.state#>>'{clock,since}')::bigint)
        ELSE 0 END)::float8 AS "activeMs",
      roster.humans,roster.bots,roster.winner
     FROM game_participants m JOIN games g ON g.id=m.game_id
     JOIN game_versions v ON v.game_id=g.id
     LEFT JOIN game_results r ON r.game_id=g.id AND r.participant_id=m.id
     CROSS JOIN LATERAL (
       SELECT count(p.profile_id)::int AS humans,count(p.bot_name)::int AS bots,
         max(coalesce(v.state->'names'->>p.id::text,n.nickname,p.bot_name) ||
             CASE WHEN p.profile_id IS NULL THEN ' (Бот)' ELSE '' END) FILTER(WHERE w.outcome='win') AS winner
       FROM game_participants p LEFT JOIN profiles n ON n.id=p.profile_id
       LEFT JOIN game_results w ON w.game_id=p.game_id AND w.participant_id=p.id
       WHERE p.game_id=g.id AND (p.eliminated_at IS NULL OR g.status IN ('finished','cancelled'))
     ) roster
     WHERE m.profile_id=$1 ORDER BY g.created_at DESC,g.id`,
    [profile],
  );
  const games = rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
  return { games, stats: statistics(games) };
}

// F03. Під час гри вибулий бачить тільки власну поразку. Повну таблицю
// читаємо після завершення і тільки для профілю з результатом у цій грі.
export async function report(
  pool: Pool,
  profile: string,
  gameId: string,
): Promise<GameEntry['report']> {
  const { rows } = await pool.query<ResultRow & { activeMs: number; createdAt: Date }>(
    `SELECT g.active_ms::float8 AS "activeMs",g.created_at AS "createdAt",p.seat,
       coalesce(v.state->'names'->>p.id::text,n.nickname,p.bot_name) AS name,
       p.profile_id IS NULL AS bot,p.profile_id IS NOT DISTINCT FROM $1 AS self,
       r.outcome,r.reason,coalesce(r.assets_returned,false) AS returned,
       coalesce((a->>'balanceCents')::float8,0) AS "balanceCents",
       coalesce((a->>'debtCents')::float8,0) AS "debtCents",
       coalesce((a->>'image')::int,0) AS image,coalesce(a->'shares','{}') AS shares,
       coalesce(a->'positions','[]') AS positions,coalesce(a->'tenders','[]') AS tenders,
       coalesce((a->>'stock')::float8,0) AS stock
     FROM games g JOIN game_versions v ON v.game_id=g.id
     JOIN game_participants p ON p.game_id=g.id LEFT JOIN profiles n ON n.id=p.profile_id
     LEFT JOIN game_results r ON r.game_id=g.id AND r.participant_id=p.id
     CROSS JOIN LATERAL (SELECT coalesce(r.assets,v.state->'unranked'->p.id::text,
       v.state->'players'->p.id::text) AS a) AS assets
     WHERE g.id=$2 AND g.status IN ('finished','cancelled') AND EXISTS (
       SELECT FROM game_participants me JOIN game_results mine
       ON mine.game_id=me.game_id AND mine.participant_id=me.id
       WHERE me.game_id=g.id AND me.profile_id=$1)
     ORDER BY p.seat`,
    [profile, gameId],
  );
  if (!rows.length) return;
  const { activeMs, createdAt } = rows[0]!;
  return {
    activeMs,
    createdAt: createdAt.toISOString(),
    rows: rows.map(({ activeMs, createdAt, ...row }) => row),
  };
}
