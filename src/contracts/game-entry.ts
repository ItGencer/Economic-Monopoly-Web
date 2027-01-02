export interface GameLink {
  id: string;
  code: string;
  session: string;
}
export type GameEntry = GameLink & {
  outcome: 'win' | 'loss' | 'cancelled' | null;
  reason?: string;
  summary?: string;
  report?: { activeMs: number; createdAt: string; rows: ResultRow[] };
};

export type ResultRow = {
  seat: number;
  name: string;
  bot: boolean;
  self: boolean;
  outcome: GameEntry['outcome'];
  reason: string | null;
  returned: boolean;
  balanceCents: number;
  debtCents: number;
  image: number;
  shares: Record<string, number>;
  positions: string[];
  tenders: string[];
  stock: number;
};

export type HistoryGame = GameLink & {
  created: boolean;
  createdAt: string;
  activeMs: number;
  humans: number;
  bots: number;
  winner: string | null;
  status: 'waiting' | 'active' | 'paused' | 'finished' | 'cancelled';
  outcome: GameEntry['outcome'];
  reason: string | null;
  historyOnly: boolean;
};
export interface ProfileGames {
  games: HistoryGame[];
  stats: { win: number; loss: number; cancelled: number; total: number; winRate: number | null };
}

export type EntryRequest =
  | { mode: 'create'; actionId: string; level: 'low' | 'medium' | 'high' }
  | { mode: 'join'; actionId: string; code: string };

export type EntryReply =
  { status: 'open'; session: string } | { status: 'missing' | 'full' | 'limit' | 'denied' };
