export interface GameSnapshot {
  gameId: string;
  participantId: string;
  version: number;
  savedAt: string;
  status: 'waiting' | 'active' | 'paused';
  waiting: { id: string; ready: boolean } | null;
}

export interface ReadyAction {
  type: 'set-ready';
  gameId: string;
  actionId: string;
  expectedVersion: number;
  waitingId: string;
  ready: boolean;
}

export type SyncReply =
  | { status: 'snapshot' | 'stale'; snapshot: GameSnapshot }
  | {
      status: 'applied' | 'replayed';
      version: number;
      result: { ready: boolean; waitingId: string };
    }
  | { status: 'denied' | 'invalid' | 'error' };

export interface GameRequests {
  sync: (reply: (response: SyncReply) => void) => void;
  action: (action: ReadyAction, reply: (response: SyncReply) => void) => void;
}

export interface GameEvents {
  update: (snapshot: GameSnapshot) => void;
  denied: () => void;
  resync: () => void;
}
