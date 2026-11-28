-- Overall rating per noun (Elo, updated on every vote).
CREATE TABLE IF NOT EXISTS items (
  id      INTEGER PRIMARY KEY,
  rating  REAL    NOT NULL DEFAULT 1500,
  wins    INTEGER NOT NULL DEFAULT 0,
  losses  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS items_rating ON items (rating DESC);

-- Head-to-head tallies, so ratings can be recomputed later (e.g. Bradley-Terry).
-- lo < hi always. No individual votes or IPs are stored.
CREATE TABLE IF NOT EXISTS pairs (
  lo      INTEGER NOT NULL,
  hi      INTEGER NOT NULL,
  lo_wins INTEGER NOT NULL DEFAULT 0,
  hi_wins INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (lo, hi)
);

-- Rate limiting. key is a salted hash of the IP plus a time bucket.
CREATE TABLE IF NOT EXISTS rate (
  key     TEXT    PRIMARY KEY,
  n       INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_expires ON rate (expires);
