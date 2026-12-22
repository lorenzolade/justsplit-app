-- JustSplit — D1 schema (database: justsplit, binding JUSTSPLIT_DB)
--
-- Apply with:
--   npx wrangler d1 execute justsplit --remote --file schema.sql
--
-- All timestamps are milliseconds since the epoch (UTC). Money columns are
-- integers in the group currency's minor unit. Deleting a group cascades to
-- every row that belongs to it.

CREATE TABLE IF NOT EXISTS groups (
  id                TEXT PRIMARY KEY,              -- 22-char base64url, 128 random bits
  name              TEXT NOT NULL,
  currency          TEXT NOT NULL,                 -- ISO 4217
  password_hash     TEXT NOT NULL,                 -- base64 PBKDF2-SHA256
  password_salt     TEXT NOT NULL,                 -- base64, 16 bytes
  password_iter     INTEGER NOT NULL,
  password_version  INTEGER NOT NULL DEFAULT 1,
  admin_token_hash  TEXT NOT NULL,                 -- base64url SHA-256
  simplify          INTEGER NOT NULL DEFAULT 0,
  status            TEXT NOT NULL DEFAULT 'active', -- active | expired | disabled
  version           INTEGER NOT NULL DEFAULT 1,
  open_balances     INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL,
  last_activity_at  INTEGER NOT NULL,
  expires_at        INTEGER NOT NULL,
  expired_at        INTEGER
);
CREATE INDEX IF NOT EXISTS idx_groups_expires ON groups(status, expires_at);
CREATE INDEX IF NOT EXISTS idx_groups_expired ON groups(status, expired_at);

CREATE TABLE IF NOT EXISTS members (
  id          TEXT PRIMARY KEY,
  group_id    TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  name_norm   TEXT NOT NULL,
  archived    INTEGER NOT NULL DEFAULT 0,
  sort_order  INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  UNIQUE (group_id, name_norm)
);
CREATE INDEX IF NOT EXISTS idx_members_group ON members(group_id, sort_order);

CREATE TABLE IF NOT EXISTS entries (
  id           TEXT PRIMARY KEY,
  group_id     TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  type         TEXT NOT NULL,                      -- expense | transfer
  description  TEXT NOT NULL DEFAULT '',
  amount       INTEGER NOT NULL,
  date         TEXT NOT NULL,                      -- YYYY-MM-DD
  payer_id     TEXT NOT NULL REFERENCES members(id),
  split_mode   TEXT NOT NULL,                      -- equal | exact | shares (transfer: exact)
  category     TEXT,
  note         TEXT,
  version      INTEGER NOT NULL DEFAULT 1,
  deleted_at   INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_entries_group ON entries(group_id, deleted_at, date);

CREATE TABLE IF NOT EXISTS entry_shares (
  entry_id      TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  member_id     TEXT NOT NULL REFERENCES members(id),
  input_value   INTEGER,                           -- modifier, exact amount or weight
  share_amount  INTEGER NOT NULL,
  PRIMARY KEY (entry_id, member_id)
);
CREATE INDEX IF NOT EXISTS idx_shares_member ON entry_shares(member_id);

CREATE TABLE IF NOT EXISTS devices (
  id            TEXT PRIMARY KEY,
  token_hash    TEXT NOT NULL UNIQUE,
  created_at    INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_devices_seen ON devices(last_seen_at);

CREATE TABLE IF NOT EXISTS sessions (
  device_id         TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  group_id          TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  role              TEXT NOT NULL,                 -- member | admin
  password_version  INTEGER NOT NULL,
  me_member_id      TEXT,                          -- "Io" on this device (UX only)
  created_at        INTEGER NOT NULL,
  PRIMARY KEY (device_id, group_id)
);
CREATE INDEX IF NOT EXISTS idx_sessions_group ON sessions(group_id);

CREATE TABLE IF NOT EXISTS audit_log (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id         TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  actor_member_id  TEXT,
  action           TEXT NOT NULL,
  target_id        TEXT,
  before_json      TEXT,
  after_json       TEXT,
  created_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_group ON audit_log(group_id, id);

CREATE TABLE IF NOT EXISTS rate_counters (
  key           TEXT NOT NULL,                     -- SHA-256 of salt + scope + day + network
  window_start  INTEGER NOT NULL,
  count         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);
CREATE INDEX IF NOT EXISTS idx_rate_window ON rate_counters(window_start);
