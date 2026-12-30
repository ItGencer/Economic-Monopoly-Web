-- E05. Профіль зберігається окремо від облікових даних браузера.
CREATE TABLE guest_sessions (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  profile_id uuid NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
