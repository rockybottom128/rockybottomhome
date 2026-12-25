-- Claude's own sign-ins, separate from dashboard sessions. Additive: no existing
-- account, session or record is changed. Only keyed digests of codes and tokens
-- are stored. Removing a connection deletes its row, which ends access at once.
CREATE TABLE claude_connections (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owner_accounts(id) ON DELETE CASCADE, client_id TEXT NOT NULL, client_name TEXT NOT NULL, scope TEXT NOT NULL, created_at INTEGER NOT NULL, last_used_at INTEGER, expires_at INTEGER NOT NULL);
CREATE INDEX claude_connections_owner ON claude_connections(owner_id);
CREATE INDEX claude_connections_expiry ON claude_connections(expires_at);
-- An approved sign-in waiting for Claude to collect it. connection_id is set when
-- collected, so a replayed code can end the connection it created.
CREATE TABLE claude_codes (code_digest TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES owner_accounts(id) ON DELETE CASCADE, client_id TEXT NOT NULL, client_name TEXT NOT NULL, redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL, scope TEXT NOT NULL, expires_at INTEGER NOT NULL, connection_id TEXT);
CREATE INDEX claude_codes_expiry ON claude_codes(expires_at);
CREATE TABLE claude_tokens (token_digest TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES claude_connections(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN ('access','refresh')), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER);
CREATE INDEX claude_tokens_connection ON claude_tokens(connection_id);
CREATE INDEX claude_tokens_expiry ON claude_tokens(expires_at);
-- Ending an owner's access or changing their password also ends Claude's access,
-- whichever code path makes the change.
CREATE TRIGGER claude_ends_with_owner AFTER UPDATE OF status ON owner_accounts WHEN NEW.status!='active'
BEGIN DELETE FROM claude_connections WHERE owner_id=NEW.id; DELETE FROM claude_codes WHERE owner_id=NEW.id; END;
CREATE TRIGGER claude_ends_with_password AFTER UPDATE OF password ON auth_account
BEGIN DELETE FROM claude_connections WHERE owner_id IN (SELECT id FROM owner_accounts WHERE auth_subject=NEW.user_id); DELETE FROM claude_codes WHERE owner_id IN (SELECT id FROM owner_accounts WHERE auth_subject=NEW.user_id); END;
