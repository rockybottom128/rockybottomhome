-- What Claude changed, and the one-use confirmations behind its bigger actions.
-- Additive: no existing record is changed.
-- An entry is saved before the change it describes, so a change is never missing
-- here. 'started' that never became 'done' means the outcome is unclear.
-- connection_id has no foreign key: the log outlives a removed connection.
CREATE TABLE claude_changes (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owner_accounts(id), connection_id TEXT NOT NULL, client_name TEXT NOT NULL, tool TEXT NOT NULL, summary TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'started' CHECK(status IN ('started','done')), created_at INTEGER NOT NULL);
CREATE INDEX claude_changes_created ON claude_changes(created_at DESC,id);
-- Only keyed digests are stored. id doubles as the retry key of the confirmed action.
CREATE TABLE claude_confirmations (value_digest TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, connection_id TEXT NOT NULL REFERENCES claude_connections(id) ON DELETE CASCADE, tool TEXT NOT NULL, content_digest TEXT NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER);
CREATE INDEX claude_confirmations_connection ON claude_confirmations(connection_id);
CREATE INDEX claude_confirmations_expiry ON claude_confirmations(expires_at);
