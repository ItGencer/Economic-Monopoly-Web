-- E05. Зберігаємо останній підтверджений знімок, журнал дій містить номери попередніх версій.
CREATE TABLE game_versions (
  game_id uuid PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  state jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE game_actions (
  game_id uuid NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  action_id text NOT NULL CHECK (btrim(action_id) <> ''),
  actor_id text NOT NULL CHECK (btrim(actor_id) <> ''),
  version integer NOT NULL CHECK (version > 0),
  result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (game_id, action_id),
  UNIQUE (game_id, version)
);

-- E06. Результат вибулого залишається в історії при подальшому скасуванні.
CREATE TABLE game_results (
  game_id uuid NOT NULL,
  participant_id uuid NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('win', 'loss', 'cancelled')),
  reason text,
  assets jsonb NOT NULL CHECK (jsonb_typeof(assets) = 'object'),
  assets_returned boolean NOT NULL DEFAULT false,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (game_id, participant_id),
  FOREIGN KEY (game_id, participant_id) REFERENCES game_participants(game_id, id)
);

CREATE UNIQUE INDEX one_winner_per_game ON game_results (game_id) WHERE outcome = 'win';
