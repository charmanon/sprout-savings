-- One row per family. `id` is the SHA-256 of the family code; the code itself is never stored.
CREATE TABLE families (
  id        TEXT PRIMARY KEY,
  seq       INTEGER NOT NULL DEFAULT 0,
  createdAt INTEGER NOT NULL
);

-- Every synced record, always scoped to a family.
CREATE TABLE records (
  family    TEXT NOT NULL REFERENCES families (id),
  store     TEXT NOT NULL,
  id        TEXT NOT NULL,
  data      TEXT NOT NULL,  -- JSON
  updatedAt INTEGER NOT NULL,
  seq       INTEGER NOT NULL,
  PRIMARY KEY (family, store, id)
);
CREATE INDEX idx_records_seq ON records (family, seq);
