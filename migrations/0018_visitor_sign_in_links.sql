-- One-time sign-in links in the emails about owner messages.
-- Additive: no existing record is changed.
-- Only keyed digests are stored, so the table cannot be used to sign in.
CREATE TABLE visitor_sign_in_links (token_digest TEXT PRIMARY KEY, visitor_id TEXT NOT NULL REFERENCES visitors(id), created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER);
CREATE INDEX visitor_sign_in_links_visitor ON visitor_sign_in_links(visitor_id);
CREATE INDEX visitor_sign_in_links_expiry ON visitor_sign_in_links(expires_at);
