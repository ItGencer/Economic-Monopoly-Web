export interface GameLink {
  id: string;
  code: string;
  session: string;
}
export type GameEntry = GameLink & {
  outcome: 'win' | 'loss' | 'cancelled' | null;
  reason?: string;
  summary?: string;
};

export type EntryRequest =
  | { mode: 'create'; actionId: string; level: 'low' | 'medium' | 'high' }
  | { mode: 'join'; actionId: string; code: string };

export type EntryReply =
  { status: 'open'; session: string } | { status: 'missing' | 'full' | 'limit' | 'denied' };
