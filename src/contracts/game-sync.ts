import type { CellType } from './board.mts';

export type Circle = 'inner' | 'outer';
export type Movement = {
  circle: Circle;
  from: number;
  path: number[];
  dice: number[];
  cellType: CellType;
  lucky: boolean;
};
export type Position = { circle: Circle; cell: number; seat: number };
export type BoardStats = {
  directorCards?: DirectorCard[];
  directorships?: string[];
  balanceCents: number;
  debtCents: number;
  image: number;
  stock: number;
  successfulDeals: number;
  hasReachedOuter: boolean;
  shares: Record<string, number>;
  tenders: string[];
  canSellShares: boolean;
};

export interface Participant {
  id: string;
  name: string;
  owner: boolean;
  bot: boolean;
  online: boolean;
  ready: boolean;
  absence?: { since: number; eligibleAt: number };
  assets?: string[];
  position?: Position;
}

export type SessionView = {
  round?: number;
  currentId: string;
  reason: 'disconnect' | 'inactivity' | null;
  inactiveId: string | null;
  remainingMs: number | null;
  runningSince: number | null;
  idleMs: number;
};

export type Opening = {
  order: string[];
  rolls: Record<string, number[]>;
  currentId: string;
};

export type SessionStatus = 'waiting' | 'active' | 'paused' | 'finished' | 'cancelled';
export type TurnPhase =
  | 'before-roll'
  | 'movement'
  | 'cell'
  | 'offer'
  | 'client-roll'
  | 'director-roll'
  | 'd20'
  | 'auction'
  | 'result'
  | 'skip';
export type TurnIntent =
  | { type: 'roll'; stepId: string }
  | { type: 'set-stake'; stepId: string; stake: number }
  | { type: 'choose-option'; stepId: string; optionId: string; quantity?: number }
  | { type: 'sell-shares'; stepId: string; company: string; quantity: number }
  | { type: 'confirm-result'; stepId: string };
export type TaxAssessment = {
  balanceCents: number;
  attemptsUsed: number;
  vatCents: number;
  militaryCents: number;
  socialCents: number;
  totalCents: number;
  afterPaymentCents: number;
  risk?: {
    attempt: number;
    chance: number;
    multiplier: number;
    liabilityCents: number;
    remainingCents: number;
    shortageCents: number;
  };
};
export type MarketOffer =
  | {
      kind: 'company';
      name: string;
      price: number;
      held: number;
      free: number;
      affordable: number;
      limit: number;
      stockAdded: number;
      stock: number;
      balanceCents: number;
    }
  | { kind: 'client'; index: number; image: number; limit: number }
  | { kind: 'tender'; name: string; price: number };

export type ShareDraw = {
  id: string;
  company: string;
  holders: { id: string; count: number }[];
  repeat: boolean;
};
export type ChanceCard = {
  photo: number;
  title: string;
  text: string;
  category: 'positive' | 'negative';
  amountCents: number;
  applied: true;
};
export type AuctionIntent = {
  type: 'auction';
  stepId: string;
} & (
  | { decision: 'draw' | 'pass' }
  | { decision: 'list'; quantity: number }
  | { decision: 'bid'; amountCents: number }
);

export type AuctionLot = {
  id: string;
  eventId: string;
  company: string;
  price: number;
  holdings: Record<string, number>;
  order: string[];
  rolls: Record<string, number[]>;
  number?: 1 | 2;
  seller?: string;
  quantity?: number;
};
export type AuctionView = AuctionLot & {
  stepId: string;
  stage: 'draw' | 'list' | 'closed' | 'raise';
  waiting: string[];
  remainingMs: number | null;
  bids: Record<string, number>;
  passed: string[];
  leader?: string;
};
export type AuctionResult = AuctionLot & {
  bids: Record<string, number>;
  openingBids: Record<string, number>;
  passed: string[];
  winner?: string;
  bankCents: number;
  compensationCents: number;
  transfers: { id: string; quantity: number; paidCents: number; lostOffice: boolean }[];
};

export type DirectorCard = { company: string; index: number };
export type DirectorStep =
  | { kind: 'select'; companies: string[] }
  | { kind: 'confirm'; company: string; image: number }
  | {
      kind: 'roll';
      company: string;
      image: number;
      index: number;
      attemptId: string;
      playerDie?: number;
    }
  | {
      kind: 'final';
      cards: DirectorCard[];
      maximum: number;
      winning: number;
      combinations: number;
    };
export type FinalScore = {
  rolls: (DirectorCard & { die: number })[];
  total: number;
  won: boolean;
};
export type TurnView = {
  director?: DirectorStep;
  finalScore?: FinalScore;
  winnerId?: string;
  auction?: AuctionView;
  auctions?: AuctionResult[];
  card?: ChanceCard;
  market?: MarketOffer;
  shareDraw?: ShareDraw;
  recipientId?: string;
  sale?: string;
  tax?: TaxAssessment;
  blocked?: { label: string; reason: string }[];
  deal?: { amountCents: number; index: number; minimum: number; winningFaces: number };
  casinoStake?: number;
  firstExit?: boolean;
  movement?: Movement;
  luckyBonus?: boolean;
  skipped?: string[];
  phase: TurnPhase;
  bonus: boolean;
  prompt?: string;
  result?: string;
  allowed: { label: string; intent: TurnIntent }[];
};

export interface GameSnapshot {
  freeShares?: Record<string, number>;
  tenderOwners?: Record<string, string>;
  tenderReceipt?: string;
  gameId: string;
  participantId: string;
  version: number;
  savedAt: string;
  status: Exclude<SessionStatus, 'finished' | 'cancelled'>;
  waiting: { id: string; ready: boolean } | null;
  participants: Participant[];
  opening: Opening | null;
  session?: SessionView;
  turn?: TurnView;
  stats?: BoardStats;
}

interface Envelope {
  gameId: string;
  actionId: string;
  expectedVersion: number;
  waitingId: string;
}

export type ReadyAction = Envelope & { type: 'set-ready'; ready: boolean };
export type RoomIntent =
  | AuctionIntent
  | TurnIntent
  | { type: 'set-ready'; ready: boolean }
  | { type: 'add-bot' }
  | { type: 'remove'; targetId: string }
  | { type: 'leave' }
  | { type: 'delete-room'; confirmed: true }
  | { type: 'cancel-game'; confirmed: true }
  | { type: 'surrender'; confirmed: true }
  | { type: 'award-loss'; targetId: string; reason: 'absence' | 'inactivity'; confirmed: true };
export type RoomAction = Envelope & RoomIntent;

export type SyncReply =
  | { status: 'snapshot' | 'stale'; snapshot: GameSnapshot }
  | {
      status: 'applied' | 'replayed';
      version: number;
      result:
        | { change: TurnIntent['type'] | 'auction'; stepId: string }
        | { ready: boolean; waitingId: string }
        | {
            change: 'add-bot' | 'remove' | 'leave' | 'surrender' | 'award-loss' | 'cancel-game';
            waitingId: string;
          };
    }
  | { status: 'denied' | 'invalid' | 'error' | 'closed' | 'result' };

export interface GameRequests {
  activity: () => void;
  sync: (reply: (response: SyncReply) => void) => void;
  action: (action: RoomAction, reply: (response: SyncReply) => void) => void;
}

export interface GameEvents {
  result: () => void;
  time: (now: number) => void;
  update: (snapshot: GameSnapshot) => void;
  denied: () => void;
  closed: () => void;
  resync: () => void;
}
