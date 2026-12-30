CREATE TABLE profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nickname text NOT NULL CHECK (btrim(nickname) <> ''),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE games (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[0-9]{6}$'),
  -- E04 / E06. Передача прав і зміна нікнейма не змінюють автора чи адресу.
  created_by uuid NOT NULL REFERENCES profiles(id),
  creator_slug text NOT NULL CHECK (btrim(creator_slug) <> ''),
  owner_id uuid,
  bot_difficulty text NOT NULL CHECK (bot_difficulty IN ('low', 'medium', 'high')),
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'active', 'paused', 'finished', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  first_turn_at timestamptz,
  ended_at timestamptz,
  active_ms bigint NOT NULL DEFAULT 0 CHECK (active_ms >= 0),
  CHECK (owner_id IS NOT NULL OR status IN ('finished', 'cancelled')),
  CHECK ((status = 'waiting') = (started_at IS NULL)),
  CHECK ((status IN ('finished', 'cancelled')) = (ended_at IS NOT NULL)),
  CHECK (first_turn_at IS NULL OR (started_at IS NOT NULL AND first_turn_at >= started_at))
);

CREATE TABLE game_participants (
  game_id uuid NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  seat smallint NOT NULL CHECK (seat BETWEEN 1 AND 6),
  profile_id uuid REFERENCES profiles(id),
  bot_name text,
  joined_at timestamptz NOT NULL DEFAULT now(),
  last_visited_at timestamptz,
  eliminated_at timestamptz,
  PRIMARY KEY (game_id, id),
  UNIQUE (game_id, seat),
  UNIQUE (game_id, profile_id),
  CHECK ((profile_id IS NULL) = (bot_name IS NOT NULL)),
  CHECK (bot_name IS NULL OR btrim(bot_name) <> '')
);

CREATE INDEX participant_games ON game_participants (profile_id, last_visited_at DESC)
  WHERE profile_id IS NOT NULL;

-- E04. Власником прав може бути лише людина цієї партії. Склад додаємо в тій самій транзакції.
ALTER TABLE games ADD CONSTRAINT owner_in_game
  FOREIGN KEY (id, owner_id) REFERENCES game_participants(game_id, profile_id)
  DEFERRABLE INITIALLY DEFERRED;
