-- E05 / F02. Повтор після втрати відповіді повертає ту саму партію.
ALTER TABLE games ADD COLUMN creation_id uuid;
CREATE UNIQUE INDEX game_creation ON games(created_by, creation_id) WHERE creation_id IS NOT NULL;
